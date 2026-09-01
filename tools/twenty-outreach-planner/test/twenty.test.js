import assert from "node:assert/strict";
import test from "node:test";

import { TwentyApiError, TwentyOutreachClient } from "../src/twenty.js";

test("loads paginated people without exposing the API key", async () => {
  const requests = [];
  const responses = [
    personSchemaResponse(),
    response({
      data: {
        people: {
          edges: [{ node: apiPerson("person-a", "cursor-a") }],
          pageInfo: { hasNextPage: true, endCursor: "cursor-a" },
        },
      },
    }),
    response({
      data: {
        people: {
          edges: [{ node: apiPerson("person-b", "cursor-b") }],
          pageInfo: { hasNextPage: false, endCursor: "cursor-b" },
        },
      },
    }),
  ];
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return responses.shift();
    },
  });

  const people = await client.loadPeople();
  assert.deepEqual(people.map((person) => person.id), ["person-a", "person-b"]);
  assert.equal(requests[0].url, "https://crm.example.test/graphql");
  assert.equal(JSON.parse(requests[0].options.body).query.includes("__type"), true);
  assert.equal(JSON.parse(requests[2].options.body).variables.after, "cursor-a");
  assert.equal(JSON.stringify(people).includes("secret-key"), false);
});

test("fails closed before loading People when an outreach field is absent from the schema", async () => {
  let peopleQueryCalled = false;
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.query.includes("__type")) {
        return personSchemaResponse(["outreachOptedOut"]);
      }
      peopleQueryCalled = true;
      return response({
        data: {
          people: {
            edges: [{ node: apiPerson("all-null") }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    },
  });

  await assert.rejects(
    () => client.loadPeople(),
    (error) =>
      error instanceof TwentyApiError && error.code === "missing_outreach_fields",
  );
  assert.equal(peopleQueryCalled, false);
});

test("fails closed when Person schema introspection is unavailable", async () => {
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async () => response({ data: { __type: null } }),
  });

  await assert.rejects(
    () => client.loadPeople(),
    (error) =>
      error instanceof TwentyApiError && error.code === "person_schema_unavailable",
  );
});

test("markReady only writes queue metadata and verifies the response", async () => {
  let request;
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      return response({
        data: {
          updatePerson: {
            id: "person-a",
            outreachStatus: "READY",
            outreachBatchDate: "2026-09-01",
            outreachRound: 1,
          },
        },
      });
    },
  });

  await client.markReady({ id: "person-a", round: 1 }, "2026-09-01");
  assert.deepEqual(request.variables.input, {
    outreachStatus: "READY",
    outreachBatchDate: "2026-09-01",
    outreachRound: 1,
  });
  assert.equal(request.query.includes("sendEmail"), false);
});

test("fails closed when pagination repeats a cursor", async () => {
  let requestCount = 0;
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async () => {
      requestCount += 1;
      if (requestCount === 1) return personSchemaResponse();
      return response({
        data: {
          people: {
            edges: [],
            pageInfo: { hasNextPage: true, endCursor: "same-cursor" },
          },
        },
      });
    },
  });

  await assert.rejects(
    () => client.loadPeople(),
    (error) => error instanceof TwentyApiError && error.code === "invalid_pagination",
  );
});

test("fails closed when Twenty does not echo the exact queued state", async () => {
  const client = new TwentyOutreachClient({
    baseUrl: "https://crm.example.test",
    apiKey: "secret-key",
    fetchImpl: async () =>
      response({
        data: {
          updatePerson: {
            id: "person-a",
            outreachStatus: "SENT",
            outreachBatchDate: "2026-09-01",
            outreachRound: 1,
          },
        },
      }),
  });

  await assert.rejects(
    () => client.markReady({ id: "person-a", round: 1 }, "2026-09-01"),
    (error) =>
      error instanceof TwentyApiError && error.code === "update_verification_failed",
  );
});

test("rejects non-HTTPS and path-bearing base URLs", () => {
  for (const baseUrl of ["http://crm.example.test", "https://crm.example.test/path"]) {
    assert.throws(
      () => new TwentyOutreachClient({ baseUrl, apiKey: "key" }),
      (error) => error instanceof TwentyApiError && error.code === "invalid_base_url",
    );
  }
});

test("rejects field names that could alter the generated query", () => {
  assert.throws(
    () =>
      new TwentyOutreachClient({
        baseUrl: "https://crm.example.test",
        apiKey: "key",
        fields: { status: "status } mutation { sendEmail" },
      }),
    (error) => error instanceof TwentyApiError && error.code === "invalid_field_name_status",
  );
});

function apiPerson(id) {
  return {
    id,
    name: { firstName: "Ada", lastName: "Jansen" },
    emails: { primaryEmail: `${id}@example.test` },
    companyId: `company-${id}`,
    company: { id: `company-${id}`, name: `Company ${id}` },
    createdAt: "2026-01-01T00:00:00.000Z",
    outreachEligible: true,
    outreachPriority: 1,
    outreachStatus: "NOT_STARTED",
    outreachBatchDate: null,
    outreachRound: null,
    outreachLegalBasis: "CONSENT",
    outreachPermissionEvidence: "consent-record-1",
    outreachOptedOut: false,
  };
}

function personSchemaResponse(omittedFields = []) {
  const omitted = new Set(omittedFields);
  const names = [
    "id",
    "name",
    "emails",
    "companyId",
    "company",
    "createdAt",
    "outreachEligible",
    "outreachPriority",
    "outreachStatus",
    "outreachBatchDate",
    "outreachRound",
    "outreachLegalBasis",
    "outreachPermissionEvidence",
    "outreachOptedOut",
  ].filter((name) => !omitted.has(name));
  return response({
    data: {
      __type: {
        fields: names.map((name) => ({ name })),
      },
    },
  });
}

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}
