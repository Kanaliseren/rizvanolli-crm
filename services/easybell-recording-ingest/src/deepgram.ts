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

/** Deepgram accepts up to 100 keyterms; the committed domain list always comes first. */
const MAX_KEYTERMS = 100;
const MAX_KEYTERM_LENGTH = 64;

/**
 * Names the recogniser otherwise mangles ("Nand" became "Nam"/"Nant", "Vlair" became
 * "Flare"): the employee, the company, and the linked contact for this specific call.
 * Values are trimmed, deduplicated case-insensitively, and never logged.
 */
export function callKeyterms(values: ReadonlyArray<string | undefined>): string[] {
  const seen = new Set(DOMAIN_KEYTERMS.map((value) => value.toLocaleLowerCase("nl-NL")));
  const keyterms: string[] = [];
  for (const raw of values) {
    const value = raw?.replace(/\s+/gu, " ").trim();
    if (!value || value.length > MAX_KEYTERM_LENGTH || !/\p{L}/u.test(value)) continue;
    const lower = value.toLocaleLowerCase("nl-NL");
    if (seen.has(lower)) continue;
    seen.add(lower);
    keyterms.push(value);
    if (DOMAIN_KEYTERMS.length + keyterms.length >= MAX_KEYTERMS) break;
  }
  return keyterms;
}

export class DeepgramClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DeepgramClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async submit(body: BodyInit, callbackUrl: string, keyterms: ReadonlyArray<string | undefined> = []): Promise<string> {
    const query = new URLSearchParams({
      language: "nl",
      model: "nova-3",
      mip_opt_out: "true",
      multichannel: "true",
      smart_format: "true",
      callback: callbackUrl,
    });
    for (const keyterm of DOMAIN_KEYTERMS) query.append("keyterm", keyterm);
    for (const keyterm of callKeyterms(keyterms)) query.append("keyterm", keyterm);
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
