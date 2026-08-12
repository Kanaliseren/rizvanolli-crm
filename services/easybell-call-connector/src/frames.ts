export type AmiValue = string | string[];
export type AmiFrame = Record<string, AmiValue>;

export const MAX_AMI_FRAME_BYTES = 1_048_576;
const delimiter = Buffer.from("\r\n\r\n");

export function parseAmiFrames(
  input: string,
  maxFrameBytes = MAX_AMI_FRAME_BYTES,
): { frames: AmiFrame[]; rest: string } {
  const parsed = parseAmiFrameBuffer(Buffer.from(input), maxFrameBytes);
  return { frames: parsed.frames, rest: parsed.rest.toString("utf8") };
}

export function amiValue(frame: AmiFrame, key: string): string | undefined {
  const value = frame[key];
  return Array.isArray(value) ? value[0] : value;
}

export class AmiFrameDecoder {
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private delimiterTail = Buffer.alloc(0);

  push(data: Buffer | string): AmiFrame[] {
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    if (chunk.length === 0) return [];

    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
    const search = this.delimiterTail.length > 0
      ? Buffer.concat([this.delimiterTail, chunk])
      : chunk;
    const hasBoundary = search.indexOf(delimiter) >= 0;
    this.delimiterTail = Buffer.from(search.subarray(Math.max(0, search.length - 3)));

    if (!hasBoundary) {
      assertFrameSize(this.bufferedBytes);
      return [];
    }

    const parsed = parseAmiFrameBuffer(
      Buffer.concat(this.chunks, this.bufferedBytes),
      MAX_AMI_FRAME_BYTES,
    );
    this.chunks = parsed.rest.length > 0 ? [parsed.rest] : [];
    this.bufferedBytes = parsed.rest.length;
    this.delimiterTail = Buffer.from(parsed.rest.subarray(Math.max(0, parsed.rest.length - 3)));
    return parsed.frames;
  }

  reset(): void {
    this.chunks = [];
    this.bufferedBytes = 0;
    this.delimiterTail = Buffer.alloc(0);
  }
}

function parseAmiFrameBuffer(
  input: Buffer,
  maxFrameBytes: number,
): { frames: AmiFrame[]; rest: Buffer } {
  const frames: AmiFrame[] = [];
  let offset = 0;
  let boundary = input.indexOf(delimiter, offset);

  while (boundary >= 0) {
    const raw = input.subarray(offset, boundary);
    assertFrameSize(raw.length, maxFrameBytes);
    const frame = parseFrame(raw.toString("utf8"));
    if (Object.keys(frame).length > 0) frames.push(frame);
    offset = boundary + delimiter.length;
    boundary = input.indexOf(delimiter, offset);
  }

  const rest = Buffer.from(input.subarray(offset));
  assertFrameSize(rest.length, maxFrameBytes);
  return { frames, rest };
}

function parseFrame(raw: string): AmiFrame {
  const frame: AmiFrame = {};

  for (const line of raw.split("\r\n")) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim();
    if (!key) continue;
    const value = line.slice(separator + 1).trim();
    const existing = frame[key];
    if (existing === undefined) frame[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else frame[key] = [existing, value];
  }

  return frame;
}

function assertFrameSize(bytes: number, maxFrameBytes = MAX_AMI_FRAME_BYTES): void {
  if (bytes > maxFrameBytes) {
    throw new Error("AMI frame exceeds the configured byte limit");
  }
}
