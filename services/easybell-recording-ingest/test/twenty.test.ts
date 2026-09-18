import assert from "node:assert/strict";
import test from "node:test";
import type { CallSummary } from "../src/summary.js";
import { renderTaskBody, renderTaskTitle, TwentyClient } from "../src/twenty.js";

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
    extensions: ["employee-a", "employee-a-inbound"],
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
  const extensionCondition = filter.and.find((condition) => condition.internalExtension);
  assert.deepEqual(extensionCondition?.internalExtension, { in: ["employee-a", "employee-a-inbound"] });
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
  const candidates = await client.findCandidates({ extensions: ["employee-a"], uploadedAt: "2026-08-27T10:01:10.000Z" });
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

const followUpSummary: CallSummary = {
  actiepunten: [
    {
      action: "Nand belt Emiel dinsdag of woensdag terug",
      deadline: "2026-09-22T07:00:00.000Z",
      kind: "CALL",
      owner: "MEDEWERKER",
      preparation: "- Vraag of de mail is aangekomen\n- Plan een demo in",
    },
    { action: "Emiel leest de informatie", deadline: null, kind: "OTHER", owner: "KLANT", preparation: null },
    {
      action: "Nand stuurt informatie per e-mail",
      deadline: "2026-09-18T15:00:00.000Z",
      kind: "EMAIL",
      owner: "MEDEWERKER",
      preparation: "Onderwerp: Informatie\n\nBeste Emiel,\n\nHierbij de informatie.\n\nMet vriendelijke groet,\nNand",
    },
  ],
  belangrijksteFeiten: [],
  dispositionReason: "BAD_TIMING",
  followUpAt: "2026-09-22T07:00:00.000Z",
  language: "DUTCH",
  nextAction: "Nand belt Emiel dinsdag of woensdag terug",
  nextActionOwner: "MEDEWERKER",
  objection: null,
  otherTaxationSoftware: [],
  outcome: "FOLLOW_UP_NEEDED",
  samenvatting: "Kort gesprek.",
  taxationMarkets: ["UNKNOWN"],
  taxationSoftware: ["UNKNOWN"],
  title: "AI-documentverzameling voor taxaties",
  voorgesteldeCrmWijzigingen: [],
};

const personId = "22222222-2222-4222-8222-222222222222";
const companyId = "33333333-3333-4333-8333-333333333333";

test("creates one linked Task per owned action item, earliest deadline first", async () => {
  const requests: GraphqlRequest[] = [];
  let taskCounter = 0;
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as GraphqlRequest;
      requests.push(request);
      if (/FindRecordingCallTaskTargets/.test(request.query)) return response({ taskTargets: { edges: [] } });
      if (/createTask\(/.test(request.query)) {
        taskCounter += 1;
        return response({ createTask: { id: `4444444${taskCounter}-4444-4444-8444-444444444444` } });
      }
      return response({ createTaskTarget: { id: "55555555-5555-4555-8555-555555555555" } });
    },
  });
  const created = await client.createFollowUpTasks({
    assigneeId: personId,
    callId: uuid,
    callTitle: "AI-documentverzameling voor taxaties",
    companyId,
    customerName: "Emiel",
    employeeName: "Nand",
    personId,
  }, followUpSummary);
  assert.equal(created, 3);
  const tasks = requests.filter((request) => /createTask\(/.test(request.query)).map((request) => request.variables.input as Record<string, unknown>);
  assert.equal(tasks.length, 3);
  assert.equal(tasks[0]?.title, "E-mail (Emiel): Nand stuurt informatie per e-mail");
  assert.equal(tasks[0]?.dueAt, "2026-09-18T15:00:00.000Z");
  assert.equal(tasks[0]?.assigneeId, personId);
  assert.equal(tasks[0]?.status, "TODO");
  assert.match((tasks[0]?.bodyV2 as { markdown: string }).markdown, /## Conceptmail\n\nOnderwerp: Informatie/);
  assert.equal(tasks[1]?.title, "Bellen (Emiel): Nand belt Emiel dinsdag of woensdag terug");
  assert.match((tasks[1]?.bodyV2 as { markdown: string }).markdown, /## Gespreksnotities/);
  assert.match((tasks[1]?.bodyV2 as { markdown: string }).markdown, /Deadline: dinsdag 22 september 2026\./);
  assert.equal(tasks[2]?.title, "Controleren (Emiel): Emiel leest de informatie");
  assert.equal(tasks[2]?.dueAt, null);
  assert.match((tasks[2]?.bodyV2 as { markdown: string }).markdown, /## Toezegging van de klant/);
  assert.match((tasks[2]?.bodyV2 as { markdown: string }).markdown, /Controleer of dit is gebeurd/);
  const targets = requests.filter((request) => /createTaskTarget\(/.test(request.query)).map((request) => request.variables.input as Record<string, unknown>);
  assert.equal(targets.length, 9);
  assert.deepEqual(targets.slice(0, 3), [
    { taskId: "44444441-4444-4444-8444-444444444444", targetCallId: uuid },
    { taskId: "44444441-4444-4444-8444-444444444444", targetPersonId: personId },
    { taskId: "44444441-4444-4444-8444-444444444444", targetCompanyId: companyId },
  ]);
});

test("never duplicates Tasks when the Call already has a Task target", async () => {
  const requests: GraphqlRequest[] = [];
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as GraphqlRequest;
      requests.push(request);
      return response({ taskTargets: { edges: [{ node: { id: uuid } }] } });
    },
  });
  const created = await client.createFollowUpTasks({
    callId: uuid, callTitle: "Gesprek", companyId: null, employeeName: "Nand", personId: null,
  }, followUpSummary);
  assert.equal(created, 0);
  assert.equal(requests.length, 1);
});

test("makes no Task request when no action item has an explicit owner", async () => {
  let calls = 0;
  const client = new TwentyClient({
    apiKey: "test-key",
    baseUrl: "https://crm.example.invalid",
    fetchImpl: async () => { calls += 1; return response({}); },
  });
  const summary: CallSummary = {
    ...followUpSummary,
    actiepunten: [{ action: "Iemand stuurt iets", deadline: null, kind: "OTHER", owner: "ONBEKEND", preparation: null }],
  };
  assert.equal(await client.createFollowUpTasks({ callId: uuid, callTitle: "Gesprek", companyId: null, employeeName: "Nand", personId: null }, summary), 0);
  assert.equal(calls, 0);
});

test("renders task titles and bodies without a customer name", () => {
  const item = followUpSummary.actiepunten[2]!;
  assert.equal(renderTaskTitle(item, {}), "E-mail: Nand stuurt informatie per e-mail");
  assert.match(renderTaskBody({ ...item, deadline: null, preparation: null }, { callTitle: "Gesprek", employeeName: "Nand" }), /Geen deadline afgesproken\./);
});
