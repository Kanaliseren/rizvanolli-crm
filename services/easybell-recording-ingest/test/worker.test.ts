import assert from "node:assert/strict";
import test from "node:test";
import type { RecordingJob } from "../src/job.js";
import { DeepgramSubmitError } from "../src/deepgram.js";
import { RecordingWorker } from "../src/worker.js";

const job: RecordingJob = {
  attempt: 0,
  byteLength: 64_044,
  callId: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-08-27T10:00:00.000Z",
  durationSeconds: 1,
  endpointName: "nand",
  extension: "employee-a",
  key: "temporary/object.wav",
  revision: 0,
  stage: "DELETING_AUDIO",
  versionId: "exact-version",
};

test("deletes the exact audio version before completing the job", async () => {
  const events: string[] = [];
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: 0,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async () => { throw new Error("unused"); } },
    outbox: {
      assertReady: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job, leaseOwner }),
      complete: async () => { events.push("complete"); },
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async () => undefined,
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async () => undefined,
      acceptTranscript: async () => "ACCEPTED" as const,
    },
    storage: {
      deleteExact: async (key, versionId) => { events.push(`delete:${key}:${versionId}`); },
      getBody: async () => { throw new Error("unused"); },
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async () => { throw new Error("unused"); } },
    twenty: {
      complete: async () => undefined,
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  assert.equal(await worker.processOne(Date.parse("2026-08-27T10:00:01.000Z")), true);
  assert.deepEqual(events, ["delete:temporary/object.wav:exact-version", "complete"]);
});

test("waits for an asynchronous callback after an unconfirmed Deepgram submit", async () => {
  let savedStage = "";
  let callbackUrl = "";
  const submitting: RecordingJob = { ...job, stage: "TRANSCRIPTION_SUBMITTING" };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: undefined,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async (_body, callback) => {
      callbackUrl = callback;
      throw new DeepgramSubmitError("deepgram_submit_unconfirmed", true);
    } },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: submitting, leaseOwner }),
      complete: async () => undefined,
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async () => undefined,
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async (_claimed, next) => { savedStage = next.stage; },
    },
    storage: {
      assertVersioningEnabled: async () => undefined,
      deleteExact: async () => undefined,
      getBody: async () => Buffer.from("audio"),
      sweepExpired: async () => 0,
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async () => { throw new Error("unused"); } },
    twenty: {
      complete: async () => undefined,
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  await worker.processOne(Date.parse("2026-08-27T10:00:01.000Z"));
  assert.equal(savedStage, "AWAITING_TRANSCRIPT");
  const callback = new URL(callbackUrl);
  assert.match(callback.searchParams.get("signature") ?? "", /^[a-f0-9]{64}$/);
  assert.equal(callback.searchParams.has("token"), false);
  assert.equal(callbackUrl.includes("callback"), true);
});

test("fails a transcript with no recognized speech without retranscription or summarization", async () => {
  const events: string[] = [];
  const noSpeech: RecordingJob = { ...job, stage: "TRANSCRIPT_READY", turns: [] };
  const unused = async () => { throw new Error("no external work expected"); };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: undefined,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: unused },
    outbox: {
      acceptTranscript: unused,
      assertReady: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: noSpeech, leaseOwner }),
      complete: unused,
      durableWrite: async () => undefined,
      enqueue: unused,
      fail: async (_claimed, failed, category) => {
        assert.equal(failed.attempt, 1);
        assert.equal(failed.stage, "TRANSCRIPT_READY");
        events.push(`fail:${category}`);
      },
      get: unused,
      listFailed: unused,
      renew: async () => undefined,
      retryFailed: unused,
      save: async () => { events.push("retry"); },
    },
    storage: { deleteExact: unused, getBody: unused, upload: unused },
    summarizer: { summarize: unused },
    twenty: {
      complete: unused,
      findCandidates: unused,
      markProcessingStatus: async (callId, status) => {
        assert.equal(callId, noSpeech.callId);
        events.push(`call:${status}`);
      },
      storeNeutralTranscript: unused,
    },
    writeLog: () => undefined,
  });
  await worker.processOne(Date.parse(job.createdAt) + 1_000);
  assert.deepEqual(events, ["call:FAILED", "fail:callback_contains_no_speech"]);
});

test("bounds callback-wait replays instead of resetting their attempt count", async () => {
  let failedCategory = "";
  const awaiting: RecordingJob = {
    ...job,
    attempt: 11,
    callbackDeadlineAt: "2026-08-27T10:00:00.000Z",
    stage: "AWAITING_TRANSCRIPT",
  };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: undefined,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async () => { throw new Error("unused"); } },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: awaiting, leaseOwner }),
      complete: async () => undefined,
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async (_claimed, _failed, category) => { failedCategory = category; },
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async () => { throw new Error("must not save exhausted callback job"); },
    },
    storage: {
      assertVersioningEnabled: async () => undefined,
      deleteExact: async () => undefined,
      getBody: async () => { throw new Error("unused"); },
      sweepExpired: async () => 0,
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async () => { throw new Error("unused"); } },
    twenty: {
      complete: async () => undefined,
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  await worker.processOne(Date.parse("2026-08-27T10:30:01.000Z"));
  assert.equal(failedCategory, "deepgram_callback_exhausted");
});

test("never automatically replays a summary after its durable in-flight checkpoint", async () => {
  let summaryCalls = 0;
  let failedCategory = "";
  const inFlight: RecordingJob = { ...job, stage: "SUMMARY_IN_FLIGHT" };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: 0,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async () => { throw new Error("unused"); } },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      checkpoint: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: inFlight, leaseOwner }),
      complete: async () => undefined,
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async (_claimed, _failed, category) => { failedCategory = category; },
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async () => undefined,
    },
    storage: {
      assertVersioningEnabled: async () => undefined,
      deleteExact: async () => undefined,
      getBody: async () => { throw new Error("unused"); },
      sweepExpired: async () => 0,
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async () => { summaryCalls += 1; throw new Error("must not run"); } },
    twenty: {
      complete: async () => undefined,
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  await worker.processOne(Date.parse("2026-08-27T10:00:01.000Z"));
  assert.equal(summaryCalls, 0);
  assert.equal(failedCategory, "cliproxy_result_unconfirmed");
});

test("durably marks a summary in flight before making its single model request", async () => {
  const events: string[] = [];
  let idempotencyKey = "";
  const summarizing: RecordingJob = {
    ...job,
    callEndedAt: "2026-08-27T10:00:00.000Z",
    customerName: "Derk",
    stage: "SUMMARIZING",
    turns: [
      { channel: 0, start: 0, end: 0.2, text: "Hallo" },
      { channel: 1, start: 0.3, end: 0.5, text: "Goedendag" },
    ],
  };
  const summary = {
    actiepunten: [],
    belangrijksteFeiten: [],
    dispositionReason: "UNKNOWN" as const,
    followUpAt: null,
    language: "DUTCH" as const,
    nextAction: "Geen actie",
    nextActionOwner: "GEEN" as const,
    objection: null,
    otherTaxationSoftware: [],
    outcome: "NO_ACTION" as const,
    samenvatting: "Kort gesprek.",
    taxationMarkets: ["UNKNOWN" as const],
    taxationSoftware: ["UNKNOWN" as const],
    title: "Korte kennismaking",
    voorgesteldeCrmWijzigingen: [],
  };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: false,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: 0,
      endpoints: [],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async () => { throw new Error("unused"); } },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      checkpoint: async (claimed, next) => {
        events.push(`checkpoint:${next.stage}`);
        claimed.job = { ...next, revision: claimed.job.revision + 1 };
      },
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: summarizing, leaseOwner }),
      complete: async () => undefined,
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async () => undefined,
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async (_claimed, next) => { events.push(`save:${next.stage}`); },
    },
    storage: {
      assertVersioningEnabled: async () => undefined,
      deleteExact: async () => undefined,
      getBody: async () => { throw new Error("unused"); },
      sweepExpired: async () => 0,
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async (transcript, _endedAt, key, speakers) => {
      events.push("model");
      idempotencyKey = key;
      assert.match(transcript, /^\[00:00:00\] Nand: Hallo$/m);
      assert.match(transcript, /^\[00:00:00\] Derk: Goedendag$/m);
      assert.deepEqual(speakers, { customer: "Derk", employee: "Nand" });
      return summary;
    } },
    twenty: {
      complete: async () => undefined,
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  await worker.processOne(Date.parse("2026-08-27T10:00:01.000Z"));
  assert.deepEqual(events, ["checkpoint:SUMMARY_IN_FLIGHT", "model", "save:UPDATING_TWENTY"]);
  assert.equal(idempotencyKey, `${"a".repeat(64)}:summary:v2`);
});

test("creates follow-up Tasks after completing the Call when the flag is enabled", async () => {
  const events: string[] = [];
  const updating: RecordingJob = {
    ...job,
    callEndedAt: "2026-08-27T10:00:00.000Z",
    companyId: "33333333-3333-4333-8333-333333333333",
    customerName: "Emiel",
    personId: "22222222-2222-4222-8222-222222222222",
    stage: "UPDATING_TWENTY",
    summary: {
      actiepunten: [{ action: "Nand stuurt informatie", deadline: null, kind: "EMAIL", owner: "MEDEWERKER", preparation: null }],
      belangrijksteFeiten: [],
      dispositionReason: "UNKNOWN",
      followUpAt: null,
      language: "DUTCH",
      nextAction: "Nand stuurt informatie",
      nextActionOwner: "MEDEWERKER",
      objection: null,
      otherTaxationSoftware: [],
      outcome: "FOLLOW_UP_NEEDED",
      samenvatting: "Kort gesprek.",
      taxationMarkets: ["UNKNOWN"],
      taxationSoftware: ["UNKNOWN"],
      title: "Informatie per e-mail",
      voorgesteldeCrmWijzigingen: [],
    },
    turns: [{ channel: 0, start: 0, end: 0.2, text: "Hallo" }],
  };
  const worker = new RecordingWorker({
    config: {
      createFollowUpTasks: true,
      deepgramCallbackToken: "callback",
      employeeChannelIndex: 0,
      endpoints: [{ extension: "employee-a", name: "nand", tokenDigest: Buffer.alloc(0), workspaceMemberId: "66666666-6666-4666-8666-666666666666" }],
      publicBaseUrl: "https://recordings.example.invalid",
    },
    deepgram: { submit: async () => { throw new Error("unused"); } },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      claim: async (leaseOwner) => ({ id: "a".repeat(64), job: updating, leaseOwner }),
      complete: async () => undefined,
      durableWrite: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" as const }),
      fail: async () => undefined,
      get: async () => null,
      listFailed: async () => [],
      renew: async () => undefined,
      retryFailed: async () => undefined,
      save: async (_claimed, next) => { events.push(`save:${next.stage}`); },
    },
    storage: {
      assertVersioningEnabled: async () => undefined,
      deleteExact: async () => undefined,
      getBody: async () => { throw new Error("unused"); },
      sweepExpired: async () => 0,
      upload: async () => { throw new Error("unused"); },
    },
    summarizer: { summarize: async () => { throw new Error("unused"); } },
    twenty: {
      complete: async () => { events.push("complete"); },
      createFollowUpTasks: async (context) => {
        events.push(`tasks:${context.assigneeId}:${context.personId}:${context.companyId}:${context.customerName}`);
        return 1;
      },
      findCandidates: async () => [],
      markProcessingStatus: async () => undefined,
      storeNeutralTranscript: async () => undefined,
    },
  });
  await worker.processOne(Date.parse("2026-08-27T10:00:01.000Z"));
  assert.deepEqual(events, [
    "complete",
    "tasks:66666666-6666-4666-8666-666666666666:22222222-2222-4222-8222-222222222222:33333333-3333-4333-8333-333333333333:Emiel",
    "save:DELETING_AUDIO",
  ]);
});
