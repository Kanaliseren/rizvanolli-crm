import assert from "node:assert/strict";
import test from "node:test";
import type { FinalizedCallEnvelope } from "../src/calls.js";
import { TwentyClient, TwentyRequestError } from "../src/twenty.js";

const external = ["+1", "202", "555", "0123"].join("");

const envelope: FinalizedCallEnvelope = {
  answeredAt: "2026-08-14T12:00:02.000Z",
  direction: "INBOUND",
  durationSeconds: 10,
  endedAt: "2026-08-14T12:00:10.000Z",
  externalPhoneE164: external,
  internalExtension: "101",
  providerCallId: "opaque-provider-id",
  providerCallKey: "a".repeat(64),
  startedAt: "2026-08-14T12:00:00.000Z",
  status: "ANSWERED",
  summary: "Inbound answered call",
};

type GraphqlRequest = { query: string; variables: Record<string, unknown> };

function response(data: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function request(init?: RequestInit): GraphqlRequest {
  return JSON.parse(String(init?.body)) as GraphqlRequest;
}

test("creates a Call linked to the one exact Person and its Company", async () => {
  const requests: GraphqlRequest[] = [];
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      if (body.query.includes("FindCallsByProviderKey")) {
        return response({ calls: { edges: [] } });
      }
      if (body.query.includes("FindLinkedCallsForNumber")) {
        return response({ calls: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindPeopleForCallMatching")) {
        return response({
          people: {
            edges: [{
              cursor: "person-cursor",
              node: {
                id: "person-1",
                companyId: "company-1",
                phones: {
                  primaryPhoneNumber: ["202", "555", "0100"].join(""),
                  primaryPhoneCallingCode: "+1",
                  primaryPhoneCountryCode: "US",
                  additionalPhones: [{ number: ["202", "555", "0123"].join(""), callingCode: "+1", countryCode: "US" }],
                },
              },
            }],
            pageInfo: { hasNextPage: false, endCursor: "person-cursor" },
          },
        });
      }
      return response({ createCall: { id: "call-1" } });
    },
  });

  assert.equal(await client.synchronize(envelope), "created");
  const create = requests.find(({ query }) => query.includes("CreateEasybellCall"));
  assert(create);
  const input = create.variables.input as Record<string, unknown>;
  assert.equal(input.matchStatus, "MATCHED");
  assert.equal(input.name, "Gesprek");
  assert.equal(input.personId, "person-1");
  assert.equal(input.companyId, "company-1");
  assert.equal("summary" in input, false);
  assert.equal(requests.some(({ query }) => query.includes("FindCompaniesForCallMatching")), false);
});

test("falls back to the exact Company phone when no Person matches", async () => {
  const requests: GraphqlRequest[] = [];
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      if (body.query.includes("FindCallsByProviderKey")) {
        return response({ calls: { edges: [] } });
      }
      if (body.query.includes("FindLinkedCallsForNumber")) {
        return response({ calls: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindPeopleForCallMatching")) {
        return response({ people: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindCompaniesForCallMatching")) {
        return response({
          companies: {
            edges: [{
              cursor: "company-cursor",
              node: {
                id: "company-1",
                phone: {
                  primaryPhoneNumber: ["202", "555", "0123"].join(""),
                  primaryPhoneCallingCode: "+1",
                  primaryPhoneCountryCode: "US",
                  additionalPhones: null,
                },
              },
            }],
            pageInfo: { hasNextPage: false, endCursor: "company-cursor" },
          },
        });
      }
      return response({ createCall: { id: "call-1" } });
    },
  });

  assert.equal(await client.synchronize(envelope), "created");
  const companyLookup = requests.find(({ query }) => query.includes("FindCompaniesForCallMatching"));
  assert(companyLookup);
  assert.match(companyLookup.query, /\bphone\s*\{/);
  const create = requests.find(({ query }) => query.includes("CreateEasybellCall"));
  assert(create);
  const input = create.variables.input as Record<string, unknown>;
  assert.equal(input.matchStatus, "MATCHED");
  assert.equal(input.personId, null);
  assert.equal(input.companyId, "company-1");
});

test("ambiguous People are terminal and never fall through to Companies", async () => {
  const requests: GraphqlRequest[] = [];
  const duplicatePhone = {
    primaryPhoneNumber: ["202", "555", "0123"].join(""),
    primaryPhoneCallingCode: "+1",
    primaryPhoneCountryCode: "US",
    additionalPhones: null,
  };
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      if (body.query.includes("FindCallsByProviderKey")) {
        return response({ calls: { edges: [] } });
      }
      if (body.query.includes("FindLinkedCallsForNumber")) {
        return response({ calls: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindPeopleForCallMatching")) {
        return response({
          people: {
            edges: [
              { cursor: "person-1", node: { id: "person-1", companyId: "company-1", phones: duplicatePhone } },
              { cursor: "person-2", node: { id: "person-2", companyId: "company-2", phones: duplicatePhone } },
            ],
            pageInfo: { hasNextPage: false, endCursor: "person-2" },
          },
        });
      }
      return response({ createCall: { id: "call-1" } });
    },
  });

  assert.equal(await client.synchronize(envelope), "created");
  assert.equal(requests.some(({ query }) => query.includes("FindCompaniesForCallMatching")), false);
  const create = requests.find(({ query }) => query.includes("CreateEasybellCall"));
  assert(create);
  const input = create.variables.input as Record<string, unknown>;
  assert.equal(input.matchStatus, "AMBIGUOUS");
  assert.equal(input.personId, null);
  assert.equal(input.companyId, null);
});

test("an uncertain create response retries through lookup and update, never a second create", async () => {
  const operations: string[] = [];
  let updateInput: Record<string, unknown> | undefined;
  let lookup = 0;
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      if (body.query.includes("FindCallsByProviderKey")) {
        operations.push("lookup");
        lookup += 1;
        return response({ calls: { edges: lookup === 1 ? [] : [{ node: { id: "call-1" } }] } });
      }
      if (body.query.includes("FindLinkedCallsForNumber")) {
        return response({ calls: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindPeopleForCallMatching")) {
        operations.push("people");
        return response({ people: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindCompaniesForCallMatching")) {
        operations.push("companies");
        return response({ companies: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("CreateEasybellCall")) {
        operations.push("create");
        throw new Error("simulated response loss after acceptance");
      }
      operations.push("update");
      updateInput = body.variables.input as Record<string, unknown>;
      return response({ updateCall: { id: "call-1" } });
    },
  });

  await assert.rejects(client.synchronize(envelope), (error: unknown) =>
    error instanceof TwentyRequestError && error.category === "network_error"
  );
  assert.equal(await client.synchronize(envelope), "updated");
  assert.equal(operations.filter((operation) => operation === "create").length, 1);
  assert.equal(operations.filter((operation) => operation === "update").length, 1);
  assert(updateInput);
  assert.equal("name" in updateInput, false);
});

test("multiple existing Calls for one provider key require reconciliation", async () => {
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async () => response({
      calls: { edges: [{ node: { id: "call-1" } }, { node: { id: "call-2" } }] },
    }),
  });
  await assert.rejects(client.synchronize(envelope), (error: unknown) =>
    error instanceof TwentyRequestError &&
    error.category === "duplicate_provider_key" &&
    error.retryable === false
  );
});

test("anonymous Calls skip Person data and remain unlinked", async () => {
  const requests: GraphqlRequest[] = [];
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      return body.query.includes("FindCallsByProviderKey")
        ? response({ calls: { edges: [] } })
        : response({ createCall: { id: "call-1" } });
    },
  });
  await client.synchronize({
    ...envelope,
    answeredAt: null,
    externalPhoneE164: null,
    status: "UNANSWERED",
  });
  assert.equal(requests.some(({ query }) => query.includes("FindPeopleForCallMatching")), false);
  const input = requests[1]?.variables.input as Record<string, unknown>;
  assert.equal(input.matchStatus, "ANONYMOUS");
  assert.equal(input.name, "Niet opgenomen");
  assert.equal(input.personId, null);
  assert.equal(input.companyId, null);
});

function historyClient(linked: Array<{ companyId: string | null; personId: string | null; providerCallKey?: string }>, requests: GraphqlRequest[]) {
  return new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      if (body.query.includes("FindCallsByProviderKey")) return response({ calls: { edges: [] } });
      if (body.query.includes("FindPeopleForCallMatching")) {
        return response({ people: { edges: [
          { cursor: "p", node: { id: "person-9", companyId: "company-9", phones: null } },
        ], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindCompaniesForCallMatching")) {
        return response({ companies: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      if (body.query.includes("FindLinkedCallsForNumber")) {
        const filter = body.variables.filter as { and: Array<Record<string, unknown>> };
        assert.deepEqual(filter.and[1], { matchStatus: { in: ["NO_MATCH", "AMBIGUOUS"] } });
        const pageSize = 2;
        const start = body.variables.lastCursor ? Number(String(body.variables.lastCursor).slice(7)) : 0;
        const slice = linked.slice(start, start + pageSize);
        const hasNextPage = start + pageSize < linked.length;
        return response({ calls: {
          edges: slice.map((node, index) => ({
            node: { id: `call-${start + index}`, providerCallKey: node.providerCallKey ?? `key-${start + index}`, ...node },
          })),
          pageInfo: { hasNextPage, endCursor: hasNextPage ? `cursor-${start + pageSize}` : null },
        } });
      }
      return response({ createCall: { id: "call-new" } });
    },
  });
}

function createdInput(requests: GraphqlRequest[]): Record<string, unknown> {
  const create = requests.find(({ query }) => query.includes("CreateEasybellCall"));
  assert(create);
  return create.variables.input as Record<string, unknown>;
}

test("learns a contact from earlier manually linked Calls to the same number", async () => {
  const requests: GraphqlRequest[] = [];
  const client = historyClient([
    { companyId: null, personId: "person-9" },
    { companyId: "company-9", personId: "person-9" },
  ], requests);
  assert.equal(await client.synchronize(envelope), "created");
  const history = requests.find(({ query }) => query.includes("FindLinkedCallsForNumber"));
  assert(history);
  const filter = history.variables.filter as { and: unknown[] };
  assert.deepEqual(filter.and[0], { externalPhoneE164: { eq: external } });
  const input = createdInput(requests);
  assert.equal(input.matchStatus, "MATCHED");
  assert.equal(input.personId, "person-9");
  assert.equal(input.companyId, "company-9");
});

test("keeps the number unlinked when earlier Calls disagree or only this Call is linked", async () => {
  const conflicting: GraphqlRequest[] = [];
  await historyClient([
    { companyId: null, personId: "person-9" },
    { companyId: null, personId: "person-8" },
  ], conflicting).synchronize(envelope);
  assert.equal(createdInput(conflicting).matchStatus, "NO_MATCH");
  assert.equal(createdInput(conflicting).personId, null);

  const self: GraphqlRequest[] = [];
  await historyClient([{ companyId: null, personId: "person-9", providerCallKey: envelope.providerCallKey }], self).synchronize(envelope);
  assert.equal(createdInput(self).matchStatus, "NO_MATCH");
});

test("learns a company-only link when earlier Calls were linked to one Company", async () => {
  const requests: GraphqlRequest[] = [];
  await historyClient([{ companyId: "company-7", personId: null }], requests).synchronize(envelope);
  const input = createdInput(requests);
  assert.equal(input.matchStatus, "MATCHED");
  assert.equal(input.personId, null);
  assert.equal(input.companyId, "company-7");
});

test("never consults history when the phone fields already matched a Person", async () => {
  const requests: GraphqlRequest[] = [];
  const client = new TwentyClient({
    apiKey: "test-api-key",
    baseUrl: "https://crm.example.invalid",
    defaultCountry: "NL",
    fetchImpl: async (_input, init) => {
      const body = request(init);
      requests.push(body);
      if (body.query.includes("FindCallsByProviderKey")) return response({ calls: { edges: [] } });
      if (body.query.includes("FindPeopleForCallMatching")) {
        return response({ people: { edges: [{ cursor: "p", node: { id: "person-1", companyId: null, phones: {
          primaryPhoneNumber: ["202", "555", "0123"].join(""), primaryPhoneCallingCode: "+1", primaryPhoneCountryCode: "US", additionalPhones: null,
        } } }], pageInfo: { hasNextPage: false, endCursor: null } } });
      }
      return response({ createCall: { id: "call-new" } });
    },
  });
  await client.synchronize(envelope);
  assert.equal(requests.some(({ query }) => query.includes("FindLinkedCallsForNumber")), false);
});

test("a company-only link to another Company makes the history disagree", async () => {
  const requests: GraphqlRequest[] = [];
  await historyClient([
    { companyId: "company-9", personId: "person-9" },
    { companyId: "company-other", personId: null },
  ], requests).synchronize(envelope);
  assert.equal(createdInput(requests).matchStatus, "NO_MATCH");
  assert.equal(createdInput(requests).personId, null);

  const agreeing: GraphqlRequest[] = [];
  await historyClient([
    { companyId: "company-9", personId: "person-9" },
    { companyId: "company-9", personId: null },
  ], agreeing).synchronize(envelope);
  assert.equal(createdInput(agreeing).personId, "person-9");
  assert.equal(createdInput(agreeing).companyId, "company-9");
});

test("reads every page of linked history and fails closed when it is truncated", async () => {
  const paged: GraphqlRequest[] = [];
  await historyClient([
    { companyId: "company-9", personId: "person-9" },
    { companyId: "company-9", personId: "person-9" },
    { companyId: "company-other", personId: null },
  ], paged).synchronize(envelope);
  assert.equal(paged.filter(({ query }) => query.includes("FindLinkedCallsForNumber")).length, 2);
  assert.equal(createdInput(paged).matchStatus, "NO_MATCH");

  const truncated: GraphqlRequest[] = [];
  await historyClient(Array.from({ length: 12 }, () => ({ companyId: null, personId: "person-9" })), truncated).synchronize(envelope);
  assert.equal(truncated.filter(({ query }) => query.includes("FindLinkedCallsForNumber")).length, 5);
  assert.equal(createdInput(truncated).matchStatus, "NO_MATCH");
});
