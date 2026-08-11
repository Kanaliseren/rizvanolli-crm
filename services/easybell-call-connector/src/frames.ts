import { createHmac } from "node:crypto";

export type AmiFrame = Record<string, string>;

export const MAX_AMI_FRAME_BYTES = 1_048_576;

export function parseAmiFrames(
  input: string,
  maxFrameBytes = MAX_AMI_FRAME_BYTES,
): { frames: AmiFrame[]; rest: string } {
  const frames: AmiFrame[] = [];
  let rest = input;
  let boundary = rest.indexOf("\r\n\r\n");

  while (boundary >= 0) {
    const raw = rest.slice(0, boundary);
    if (Buffer.byteLength(raw, "utf8") > maxFrameBytes) {
      throw new Error("AMI frame exceeds the configured byte limit");
    }
    rest = rest.slice(boundary + 4);
    const frame: AmiFrame = {};

    for (const line of raw.split("\r\n")) {
      const separator = line.indexOf(":");
      if (separator < 0) continue;
      const key = line.slice(0, separator).trim();
      if (!key) continue;
      frame[key] = line.slice(separator + 1).trim();
    }

    if (Object.keys(frame).length > 0) frames.push(frame);
    boundary = rest.indexOf("\r\n\r\n");
  }

  if (Buffer.byteLength(rest, "utf8") > maxFrameBytes) {
    throw new Error("AMI frame exceeds the configured byte limit");
  }

  return { frames, rest };
}

export class AmiFrameDecoder {
  private buffer = "";

  push(data: string): AmiFrame[] {
    const parsed = parseAmiFrames(this.buffer + data);
    this.buffer = parsed.rest;
    return parsed.frames;
  }

  reset(): void {
    this.buffer = "";
  }
}

const safeKeys = new Set(["Event", "Privilege", "Response", "DialStatus", "ChannelStateDesc"]);

export function anonymizeFrame(frame: AmiFrame, hashKey: string): AmiFrame {
  const anonymized: AmiFrame = {};

  for (const [key, value] of Object.entries(frame)) {
    if (safeKeys.has(key)) {
      anonymized[key] = value;
      continue;
    }

    anonymized[key] = createHmac("sha256", hashKey)
      .update(value)
      .digest("hex")
      .slice(0, 16);
  }

  return anonymized;
}
