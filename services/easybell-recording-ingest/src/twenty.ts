import { z } from "zod";
import type { CallCandidate } from "./correlation.js";
import { renderNextAction, type CallSummary } from "./summary.js";
import type { SpeakerLabels } from "./transcript.js";
import { ProviderError } from "./retry.js";

const FIND_CALLS = `
query FindRecordingCallCandidates($filter: CallFilterInput!, $limit: Int!, $lastCursor: String) {
  calls(filter: $filter, first: $limit, after: $lastCursor, orderBy: [{ endedAt: AscNullsLast }, { id: AscNullsLast }]) {
    edges {
      node {
        id providerCallKey providerCallId internalExtension durationSeconds
        answeredAt endedAt status matchStatus personId companyId
        person { name { firstName lastName } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const UPDATE_CALL = `
mutation UpdateRecordingCall($id: UUID!, $input: CallUpdateInput!) {
  updateCall(id: $id, data: $input) { id }
}`;

const candidateSchema = z.object({
  answeredAt: z.string().datetime({ offset: true }),
  companyId: z.string().uuid().nullable(),
  durationSeconds: z.number().nonnegative(),
  endedAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
  internalExtension: z.string(),
  matchStatus: z.enum(["MATCHED", "NO_MATCH", "AMBIGUOUS", "ANONYMOUS"]),
  person: z.object({
    name: z.object({
      firstName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
    }).nullable().optional(),
  }).nullable().optional(),
  personId: z.string().uuid().nullable(),
  providerCallId: z.string(),
  providerCallKey: z.string(),
  status: z.enum(["ANSWERED", "UNANSWERED"]),
});

const callsResponseSchema = z.object({
  calls: z.object({
    edges: z.array(z.object({ node: candidateSchema })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }),
});

const mutationResponseSchema = z.object({ updateCall: z.object({ id: z.string().uuid() }) });

export interface TwentyClientOptions {
  apiKey: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class TwentyClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: TwentyClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async findCandidates(input: { extension: string; uploadedAt: string }): Promise<CallCandidate[]> {
    const uploadedAt = Date.parse(input.uploadedAt);
    const candidates: CallCandidate[] = [];
    let lastCursor: string | null = null;
    const seen = new Set<string>();
    for (;;) {
      const data = await this.graphql(FIND_CALLS, {
        filter: {
          and: [
            { internalExtension: { eq: input.extension } },
            { status: { eq: "ANSWERED" } },
            { endedAt: { gte: new Date(uploadedAt - 2 * 60 * 60_000).toISOString() } },
            { endedAt: { lte: new Date(uploadedAt + 60_000).toISOString() } },
          ],
        },
        lastCursor,
        limit: 60,
      });
      const parsed = callsResponseSchema.safeParse(data);
      if (!parsed.success) throw new ProviderError("twenty_invalid_candidates", true);
      candidates.push(...parsed.data.calls.edges.map((edge) => edge.node));
      if (candidates.length > 600) throw new ProviderError("twenty_candidate_window_too_large", false);
      if (!parsed.data.calls.pageInfo.hasNextPage) return candidates;
      const cursor = parsed.data.calls.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new ProviderError("twenty_invalid_pagination", false);
      seen.add(cursor);
      lastCursor = cursor;
    }
  }

  async markProcessingStatus(id: string, status: ProcessingStatus): Promise<void> {
    await this.update(id, { processingStatus: status });
  }

  async storeNeutralTranscript(id: string, transcript: string): Promise<void> {
    await this.update(id, { processingStatus: "TRANSCRIBING", transcript: { markdown: transcript } });
  }

  async complete(
    id: string,
    transcript: string,
    summary: CallSummary,
    renderedSummary: string,
    speakers: SpeakerLabels = {},
  ): Promise<void> {
    await this.update(id, {
      followUpAt: summary.followUpAt,
      language: summary.language,
      name: summary.title,
      nextAction: renderNextAction(summary, speakers),
      outcome: summary.outcome,
      processingStatus: "COMPLETE",
      summary: { markdown: renderedSummary },
      transcript: { markdown: transcript },
    });
  }

  private async update(id: string, input: Record<string, unknown>): Promise<void> {
    const data = await this.graphql(UPDATE_CALL, { id, input });
    if (!mutationResponseSchema.safeParse(data).success) {
      throw new ProviderError("twenty_invalid_mutation", true);
    }
  }

  private async graphql(query: string, variables: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}/graphql`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new ProviderError("twenty_network", true);
    }
    if (!response.ok) {
      throw new ProviderError(
        `twenty_http_${response.status}`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ProviderError("twenty_invalid_json", true);
    }
    const envelope = z.object({
      data: z.unknown().optional(),
      errors: z.array(z.object({
        extensions: z.object({ code: z.string().optional() }).passthrough().optional(),
      }).passthrough()).optional(),
    }).safeParse(payload);
    if (!envelope.success) throw new ProviderError("twenty_invalid_response", true);
    if (envelope.data.errors?.length) {
      const permanent = new Set(["BAD_USER_INPUT", "FORBIDDEN", "GRAPHQL_VALIDATION_FAILED", "UNAUTHENTICATED"]);
      const isPermanent = envelope.data.errors.some((error) => {
        const code = error.extensions?.code;
        return code !== undefined && permanent.has(code);
      });
      throw new ProviderError("twenty_graphql_error", !isPermanent);
    }
    if (envelope.data.data === undefined) throw new ProviderError("twenty_invalid_response", true);
    return envelope.data.data;
  }
}

export type ProcessingStatus = "UPLOADED" | "TRANSCRIBING" | "SUMMARIZING" | "COMPLETE" | "FAILED";
