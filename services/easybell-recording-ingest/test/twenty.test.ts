import assert from "node:assert/strict";
import test from "node:test";
import type { CallSummary } from "../src/summary.js";
import { TwentyClient } from "../src/twenty.js";

type GraphqlRequest = { query: string; variables: Record<string, unknown> };
const uuid = "11111111-1111-4111-8111-111111111111";

function response(data: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ data }), { status: 200 });
}

test("queries conservative existing-Call metadata and never exposes a create operation", async () => {
  let request: GraphqlRequest | undefined;
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async (_url, init) => {
      request = JSON.parse(String(init?.body)) as GraphqlRequest;
      return response({ calls: { edges: [{ node: {
        answeredAt: "2026-08-27T10:00:00.000Z",
        companyId: null,
        durationSeconds: 60,
        endedAt: "2026-08-27T10:01:00.000Z",
        id: uuid,
        internalExtension: "employee-a",
        matchStatus: "MATCHED",
        person: { name: { firstName: "Derk", lastName: "Voorbeeld" } },
        personId: uuid,
        providerCallId: "opaque",
        providerCallKey: "opaque-key",
        status: "ANSWERED",
      } }], pageInfo: { hasNextPage: false, endCursor: null } } });
    },
  });
  const candidates = await client.findCandidates({
    extension: "employee-a",
    uploadedAt: "2026-08-27T10:01:10.000Z",
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].person?.name?.firstName, "Derk");
  assert.ok(request);
  assert.match(request.query, /FindRecordingCallCandidates/);
  assert.match(request.query, /person \{ name \{ firstName lastName \} \}/);
  assert.doesNotMatch(request.query, /createCall|people\s*\(|companies\s*\(/);
  const filter = request.variables.filter as { and: Array<Record<string, Record<string, unknown>>> };
  const endedAtOperators = filter.and
    .filter((condition) => condition.endedAt)
    .map((condition) => Object.keys(condition.endedAt ?? {}));
  assert.deepEqual(endedAtOperators, [["gte"], ["lte"]]);
});

test("completes only the existing Call with the reviewed structured fields", async () => {
  let request: GraphqlRequest | undefined;
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async (_url, init) => {
      request = JSON.parse(String(init?.body)) as GraphqlRequest;
      return response({ updateCall: { id: uuid } });
    },
  });
  const summary: CallSummary = {
    actiepunten: [],
    belangrijksteFeiten: [],
    dispositionReason: "UNKNOWN",
    followUpAt: null,
    language: "DUTCH",
    nextAction: "Stuurt de bevestiging per e-mail.",
    nextActionOwner: "KLANT",
    objection: null,
    otherTaxationSoftware: [],
    outcome: "FOLLOW_UP_NEEDED",
    samenvatting: "Kort gesprek.",
    taxationMarkets: ["UNKNOWN"],
    taxationSoftware: ["UNKNOWN"],
    title: "Bevestiging van de vervolgstap",
    voorgesteldeCrmWijzigingen: [],
  };
  await client.complete(uuid, "labelled transcript", summary, "rendered summary", {
    customer: "Derk",
    employee: "Nand",
  });
  assert.ok(request);
  const input = request.variables.input as Record<string, unknown>;
  assert.deepEqual(input, {
    followUpAt: null,
    language: "DUTCH",
    name: "Bevestiging van de vervolgstap",
    nextAction: "Derk: Stuurt de bevestiging per e-mail.",
    outcome: "FOLLOW_UP_NEEDED",
    processingStatus: "COMPLETE",
    summary: { markdown: "rendered summary" },
    transcript: { markdown: "labelled transcript" },
  });
  assert.doesNotMatch(request.query, /createCall/);
});

test("stores the neutral transcript with Twenty's rich-text input shape", async () => {
  let request: GraphqlRequest | undefined;
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async (_url, init) => {
      request = JSON.parse(String(init?.body)) as GraphqlRequest;
      return response({ updateCall: { id: uuid } });
    },
  });

  await client.storeNeutralTranscript(uuid, "neutral transcript");

  assert.ok(request);
  assert.deepEqual(request.variables.input, {
    processingStatus: "TRANSCRIBING",
    transcript: { markdown: "neutral transcript" },
  });
});

test("paginates the entire candidate window before correlation can decide", async () => {
  let page = 0;
  const node = {
    answeredAt: "2026-08-27T10:00:00.000Z",
    companyId: null,
    durationSeconds: 60,
    endedAt: "2026-08-27T10:01:00.000Z",
    id: uuid,
    internalExtension: "employee-a",
    matchStatus: "MATCHED",
    personId: uuid,
    providerCallId: "opaque",
    providerCallKey: "opaque-key",
    status: "ANSWERED",
  };
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async () => {
      page += 1;
      return page === 1
        ? response({ calls: { edges: [{ node }], pageInfo: { hasNextPage: true, endCursor: "next" } } })
        : response({ calls: { edges: [{ node: { ...node, id: "22222222-2222-4222-8222-222222222222" } }], pageInfo: { hasNextPage: false, endCursor: null } } });
    },
  });
  const candidates = await client.findCandidates({ extension: "employee-a", uploadedAt: "2026-08-27T10:01:10.000Z" });
  assert.equal(candidates.length, 2);
  assert.equal(page, 2);
});

test("retries transient GraphQL errors but classifies forbidden errors as permanent", async () => {
  const transient = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async () => new Response(JSON.stringify({ errors: [{ extensions: { code: "INTERNAL_SERVER_ERROR" } }] }), { status: 200 }),
  });
  await assert.rejects(
    transient.markProcessingStatus(uuid, "FAILED"),
    (error: unknown) => typeof error === "object" && error !== null && "retryable" in error && error.retryable === true,
  );
  const forbidden = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async () => new Response(JSON.stringify({ errors: [{ extensions: { code: "FORBIDDEN" } }] }), { status: 200 }),
  });
  await assert.rejects(
    forbidden.markProcessingStatus(uuid, "FAILED"),
    (error: unknown) => typeof error === "object" && error !== null && "retryable" in error && error.retryable === false,
  );
});
