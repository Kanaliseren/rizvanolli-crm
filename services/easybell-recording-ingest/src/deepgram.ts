import { z } from "zod";
import { deepgramResponseSchema, type DeepgramResponse } from "./transcript.js";
import { ProviderError } from "./retry.js";

const DOMAIN_KEYTERMS = [
  "Flux",
  "Kate",
  "TaxatieWeb",
  "woningtaxatie",
  "zakelijke taxatie",
  "woning in verhuurde staat",
  "taxatiedossier",
  "Kadaster",
  "bestemmingsplan",
] as const;

export interface DeepgramClientOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class DeepgramClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DeepgramClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async submit(body: BodyInit, callbackUrl: string): Promise<string> {
    const query = new URLSearchParams({
      language: "multi",
      model: "nova-3",
      mip_opt_out: "true",
      multichannel: "true",
      smart_format: "true",
      callback: callbackUrl,
    });
    for (const keyterm of DOMAIN_KEYTERMS) query.append("keyterm", keyterm);
    let response: Response;
    try {
      response = await this.fetchImpl(`https://api.eu.deepgram.com/v1/listen?${query}`, {
        method: "POST",
        headers: {
          authorization: `Token ${this.options.apiKey}`,
          "content-type": "audio/wav",
        },
        body,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 180_000),
        // Node requires this for streaming request bodies. It is intentionally
        // local because the DOM RequestInit type does not expose the extension.
        ...({ duplex: "half" } as Record<string, unknown>),
      });
    } catch {
      throw new DeepgramSubmitError("deepgram_submit_unconfirmed", true);
    }
    if (!response.ok) {
      throw new DeepgramSubmitError(
        `deepgram_http_${response.status}`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new DeepgramSubmitError("deepgram_submit_unconfirmed", true);
    }
    const parsed = submissionResponseSchema.safeParse(payload);
    if (!parsed.success) throw new DeepgramSubmitError("deepgram_submit_unconfirmed", true);
    return parsed.data.request_id;
  }
}

const submissionResponseSchema = z.object({ request_id: z.string().uuid() });

export class DeepgramSubmitError extends ProviderError {}

export function validateDeepgramCallback(payload: unknown, expectedDurationSeconds: number): DeepgramResponse {
  const parsed = deepgramResponseSchema.safeParse(payload);
  if (!parsed.success) throw new ProviderError("deepgram_invalid_callback", false);
  const tolerance = Math.max(0.25, expectedDurationSeconds * 0.005);
  if (Math.abs(parsed.data.metadata.duration - expectedDurationSeconds) > tolerance) {
    throw new ProviderError("deepgram_duration_mismatch", false);
  }
  return parsed.data;
}
