import assert from "node:assert/strict";
import { test } from "vitest";
import type { ProjectedEmail } from "../src/emails.js";
import {
  isFatalTwentyError,
  RequestBudgeter,
  TwentyClient,
  TwentyRequestError,
} from "../src/twenty.js";

interface GraphqlRequest {
  query: string;
  variables: Record<string, unknown>;
}

function request(init?: RequestInit): GraphqlRequest {
  return JSON.parse(String(init?.body)) as GraphqlRequest;
}

function response(data: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function connection(
  nodes: Record<string, unknown>[],
  pageInfo: { endCursor?: string; hasNextPage: boolean },
): Record<string, unknown> {
  return {
    edges: nodes.map((node) => ({ node })),
    pageInfo: { endCursor: pageInfo.endCursor ?? null, hasNextPage: pageInfo.hasNextPage },
  };
}

function client(
  fetchImpl: typeof fetch,
  options: { pageSize?: number } = {},
): TwentyClient {
  return new TwentyClient({
    apiKey: "test-only-api-key",
    baseUrl: "https://crm.example.invalid",
    budgeter: new RequestBudgeter({ requestsPerMinute: 1_000 }),
    fetchImpl,
    ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
  });
}

const messageId = "11111111-1111-4111-8111-111111111111";

function projected(sourceMessageId: string): ProjectedEmail {
  return {
    body: "",
    companyId: null,
    direction: "INCOMING",
    fromHandle: "",
    fromName: "",
    name: "(no subject)",
    personId: null,
    receivedAt: null,
    recipients: "",
    sourceCursor: null,
    sourceMessageId,
    sourceThreadId: null,
    teamMembers: "",
  };
}

test("the request budgeter holds the connector inside THROTTLE_RPM", async () => {
  let clock = 0;
  const sleeps: number[] = [];
  const budgeter = new RequestBudgeter({
    now: () => clock,
    requestsPerMinute: 3,
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      clock += milliseconds;
    },
  });

  for (let index = 0; index < 3; index += 1) await budgeter.take();
  assert.deepEqual(sleeps, []);

  await budgeter.take();
  assert.deepEqual(sleeps, [60_000]);
  assert.equal(clock, 60_000);

  // The window slides: after waiting out the oldest request, three more fit.
  await budgeter.take();
  await budgeter.take();
  assert.equal(sleeps.length, 1);
});

test("every core-API request passes through the budget and carries the key", async () => {
  const sleeps: number[] = [];
  let clock = 0;
  const budgeter = new RequestBudgeter({
    now: () => clock,
    requestsPerMinute: 2,
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      clock += milliseconds;
    },
  });
  const headers: (HeadersInit | undefined)[] = [];
  const urls: string[] = [];
  const twenty = new TwentyClient({
    apiKey: "test-only-api-key",
    baseUrl: "https://crm.example.invalid",
    budgeter,
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      headers.push(init?.headers);
      return response({ messages: connection([], { hasNextPage: false }) });
    },
  });

  await twenty.findMessagesByIds([messageId]);
  await twenty.findMessagesByIds(["22222222-2222-4222-8222-222222222222"]);
  await twenty.findMessagesByIds(["33333333-3333-4333-8333-333333333333"]);

  assert.equal(twenty.requestCount, 3);
  assert.deepEqual(sleeps, [60_000]);
  assert.equal(urls[0], "https://crm.example.invalid/graphql");
  assert.deepEqual(headers[0], {
    authorization: "Bearer test-only-api-key",
    "content-type": "application/json",
  });
});

test("associations are paged ascending from the cursor timestamp with gte", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({
      messageChannelMessageAssociations: connection(
        [{ createdAt: "2026-08-18T10:00:00.000Z", direction: "INCOMING", id: "a", messageId }],
        { endCursor: "cursor-1", hasNextPage: true },
      ),
    });
  });

  const page = await twenty.listAssociationsSince("2026-08-18T09:00:00.000Z", 60);
  assert.deepEqual(page.rows, [{
    createdAt: "2026-08-18T10:00:00.000Z",
    direction: "INCOMING",
    id: "a",
    messageId,
  }]);
  assert.equal(page.hasNextPage, true);
  assert.equal(page.endCursor, "cursor-1");
  assert.deepEqual(requests[0]?.variables.filter, {
    createdAt: { gte: "2026-08-18T09:00:00.000Z" },
  });
  assert.equal(requests[0]?.variables.limit, 60);
  assert.match(String(requests[0]?.query), /orderBy: \[\{ createdAt: AscNullsLast \}/);
});

test("bulk joins filter by messageId in […] and paginate to exhaustion", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    const body = request(init);
    requests.push(body);
    const page = requests.length;
    return response({
      messageParticipants: connection(
        [{
          displayName: null,
          handle: "handle@example.invalid",
          id: `participant-${page}`,
          messageId,
          personId: null,
          role: "to",
          workspaceMemberId: null,
        }],
        page === 1 ? { endCursor: "cursor-1", hasNextPage: true } : { hasNextPage: false },
      ),
    });
  });

  const participants = await twenty.findParticipantsByMessageIds([messageId, messageId]);
  assert.equal(participants.length, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0]?.variables.filter, { messageId: { in: [messageId] } });
  // Twenty caps a response at 200 top-level records, so joins ask for exactly that.
  assert.equal(requests[0]?.variables.limit, 200);
  assert.equal(requests[1]?.variables.lastCursor, "cursor-1");
});

test("bulk lookups are chunked instead of issuing per-message requests", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({ messages: connection([], { hasNextPage: false }) });
  }, { pageSize: 2 });

  await twenty.findMessagesByIds(["a", "b", "c", "d", "e"]);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[0]?.variables.filter, { id: { in: ["a", "b"] } });
  assert.deepEqual(requests[2]?.variables.filter, { id: { in: ["e"] } });
});

test("a repeated pagination cursor fails closed and non-retryably", async () => {
  const twenty = client(async () =>
    response({
      messages: connection([{ id: messageId, isDraft: false }], {
        endCursor: "same",
        hasNextPage: true,
      }),
    }));
  await assert.rejects(twenty.crawlMessages(), (error: unknown) => {
    assert.equal(error instanceof TwentyRequestError, true);
    assert.equal((error as TwentyRequestError).category, "invalid_pagination");
    assert.equal((error as TwentyRequestError).retryable, false);
    return true;
  });
});

test("the source-message lookup is limited to two live records", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({
      inboxEmails: {
        edges: [
          {
            node: {
              body: "",
              companyId: null,
              direction: "INCOMING",
              fromHandle: "",
              fromName: "",
              id: "email-1",
              name: "(no subject)",
              personId: null,
              receivedAt: null,
              recipients: "",
              sourceCursor: null,
              sourceMessageId: messageId,
              sourceThreadId: null,
              teamMembers: "",
            },
          },
        ],
      },
    });
  });

  const found = await twenty.findEmailsBySourceMessageId(messageId);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.id, "email-1");
  assert.equal(requests[0]?.variables.limit, 2);
  assert.equal(requests[0]?.variables.sourceMessageId, messageId);
});

test("the soft-deleted twin lookup asks for deleted records explicitly", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({ inboxEmails: { edges: [{ node: { id: "twin-1" } }] } });
  });
  assert.deepEqual(await twenty.findDeletedEmailIdsBySourceMessageId(messageId), ["twin-1"]);
  assert.match(String(requests[0]?.query), /deletedAt: \{ is: NOT_NULL \}/);
});

test("a unique violation is classified permanently, without leaking the message", async () => {
  const twenty = client(async () =>
    new Response(
      JSON.stringify({
        errors: [{
          message:
            'duplicate key value violates unique constraint "IDX_INBOX_EMAIL_SOURCE_MESSAGE_ID"',
        }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
  await assert.rejects(
    twenty.createEmail({
      body: "",
      companyId: null,
      direction: "INCOMING",
      fromHandle: "",
      fromName: "",
      name: "(no subject)",
      personId: null,
      receivedAt: null,
      recipients: "",
      sourceCursor: null,
      sourceMessageId: messageId,
      sourceThreadId: null,
      teamMembers: "",
    }),
    (error: unknown) => {
      const failure = error as TwentyRequestError;
      assert.equal(failure.category, "unique_violation");
      assert.equal(failure.retryable, false);
      assert.equal(failure.message.includes("duplicate key"), false);
      return true;
    },
  );
});

test("the live v2.31.1 duplicate-entry shape classifies as unique_violation, not a fatal fault", async () => {
  // Verified against a real self-hosted v2.31.1 server (staging gate run,
  // 2026-08-18): the GraphQL surface never carries the PostgreSQL wording.
  const liveServerError = {
    message: "A duplicate entry was detected",
    extensions: {
      code: "BAD_USER_INPUT",
      userFriendlyMessage:
        "This inboxEmail already exists. Please use a different value.",
    },
  };
  const twenty = client(async () =>
    new Response(JSON.stringify({ errors: [liveServerError] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
  await assert.rejects(
    twenty.createEmail({
      body: "",
      companyId: null,
      direction: "INCOMING",
      fromHandle: "",
      fromName: "",
      name: "(no subject)",
      personId: null,
      receivedAt: null,
      recipients: "",
      sourceCursor: null,
      sourceMessageId: messageId,
      sourceThreadId: null,
      teamMembers: "",
    }),
    (error: unknown) => {
      const failure = error as TwentyRequestError;
      assert.equal(failure.category, "unique_violation");
      assert.equal(failure.retryable, false);
      assert.equal(isFatalTwentyError(failure), false);
      assert.equal(failure.message.includes("duplicate entry"), false);
      return true;
    },
  );
});

test("a duplicate-entry message alone classifies as unique_violation even without extensions", async () => {
  const twenty = client(async () =>
    new Response(
      JSON.stringify({ errors: [{ message: "A duplicate entry was detected" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
  await assert.rejects(
    twenty.findEmailsBySourceMessageIds([messageId]),
    (error: unknown) => {
      const failure = error as TwentyRequestError;
      assert.equal(failure.category, "unique_violation");
      return true;
    },
  );
});

test("only message-scoped permanent errors stay per-message; the rest fail closed", () => {
  assert.equal(isFatalTwentyError(new TwentyRequestError("http_403", false)), true);
  assert.equal(isFatalTwentyError(new TwentyRequestError("graphql_error", false)), true);
  assert.equal(isFatalTwentyError(new TwentyRequestError("invalid_pagination", false)), true);
  assert.equal(isFatalTwentyError(new TwentyRequestError("unique_violation", false)), false);
  assert.equal(isFatalTwentyError(new TwentyRequestError("missing_source_message", false)), false);
  assert.equal(isFatalTwentyError(new TwentyRequestError("http_500", true)), false);
  assert.equal(isFatalTwentyError(new Error("boom")), false);
});

test("a batch of new replicas costs one request, and a rejection degrades once", async () => {
  const requests: GraphqlRequest[] = [];
  let batchAvailable = false;
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    if (!batchAvailable) {
      return new Response(
        JSON.stringify({
          errors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" }, message: "unknown field" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return response({ createInboxEmails: [{ id: "email-1" }, { id: "email-2" }] });
  });
  const emails = [projected("m-1"), projected("m-2")];

  // The plural mutation is missing on this server: the caller is told to fall
  // back, and no further batch request is ever issued.
  const rejected = await twenty.createEmails(emails);
  assert.equal(rejected.written, false);
  assert.equal(rejected.category, "graphql_error");
  assert.equal(requests.length, 1);

  batchAvailable = true;
  const afterRejection = await twenty.createEmails(emails);
  assert.equal(afterRejection.written, false);
  assert.equal(afterRejection.category, "batch_unsupported");
  assert.equal(requests.length, 1);

  const fresh = client(async (_url, init) => {
    requests.push(request(init));
    return response({ createInboxEmails: [{ id: "email-1" }, { id: "email-2" }] });
  });
  assert.deepEqual(await fresh.createEmails(emails), { category: null, written: true });
  assert.equal(requests.length, 2);
  const batched = requests[1]?.variables.input;
  assert.equal(Array.isArray(batched) && batched.length, 2);
  assert.match(String(requests[1]?.query), /createInboxEmails/);
});

test("a unique violation inside a batch does not disable batching", async () => {
  const twenty = client(async () =>
    new Response(
      JSON.stringify({ errors: [{ message: "duplicate key value violates unique constraint" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
  const first = await twenty.createEmails([projected("m-1")]);
  assert.deepEqual(first, { category: "unique_violation", written: false });
  // Still attempted, rather than permanently degraded to single-record writes.
  const second = await twenty.createEmails([projected("m-1")]);
  assert.equal(second.category, "unique_violation");
});

test("HTTP and GraphQL failures are classified opaquely", async () => {
  const statuses = new Map<number, boolean>([[429, true], [500, true], [403, false]]);
  for (const [status, retryable] of statuses) {
    const twenty = client(async () => new Response("nope", { status }));
    await assert.rejects(twenty.crawlEmails(), (error: unknown) => {
      const failure = error as TwentyRequestError;
      assert.equal(failure.category, `http_${status}`);
      assert.equal(failure.retryable, retryable);
      return true;
    });
  }

  const forbidden = client(async () =>
    new Response(JSON.stringify({ errors: [{ extensions: { code: "FORBIDDEN" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
  await assert.rejects(forbidden.crawlEmails(), (error: unknown) => {
    const failure = error as TwentyRequestError;
    assert.equal(failure.category, "graphql_error");
    assert.equal(failure.retryable, false);
    return true;
  });

  const offline = client(async () => {
    throw new Error("connection reset");
  });
  await assert.rejects(offline.crawlEmails(), (error: unknown) => {
    const failure = error as TwentyRequestError;
    assert.equal(failure.category, "network_error");
    assert.equal(failure.retryable, true);
    assert.equal(failure.message.includes("connection reset"), false);
    return true;
  });
});

test("retention deletes with destroy, never soft delete", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({ destroyInboxEmail: { id: "email-1" } });
  });
  assert.equal(await twenty.destroyEmail("email-1"), "email-1");
  assert.match(String(requests[0]?.query), /destroyInboxEmail\(id: \$id\)/);
  assert.equal(String(requests[0]?.query).includes("deleteInboxEmail"), false);
});

test("the refresh window filters replicas by receivedAt", async () => {
  const requests: GraphqlRequest[] = [];
  const twenty = client(async (_url, init) => {
    requests.push(request(init));
    return response({ inboxEmails: connection([], { hasNextPage: false }) });
  });
  await twenty.listEmailsReceivedSince("2026-05-20T00:00:00.000Z");
  await twenty.listEmailsReceivedSince(null);
  assert.deepEqual(requests[0]?.variables.filter, {
    receivedAt: { gte: "2026-05-20T00:00:00.000Z" },
  });
  assert.deepEqual(requests[1]?.variables.filter, {});
});
