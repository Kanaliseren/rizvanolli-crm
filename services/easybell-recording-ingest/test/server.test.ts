import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { createIngestServer } from "../src/server.js";
import { MAX_UPLOAD_BYTES } from "../src/wav.js";

const token = "a".repeat(48);
const endpoint = {
  extensions: ["employee-a"],
  name: "nand" as const,
  tokenDigest: createHash("sha256").update(token).digest(),
};

test("rejects bad authentication without touching storage", async () => {
  let uploads = 0;
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: "c".repeat(48),
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" }),
      get: async () => null,
    },
    storage: {
      deleteExact: async () => undefined,
      upload: async () => {
        uploads += 1;
        throw new Error("should not upload");
      },
    },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/easybell/recordings?token=wrong`, {
    method: "PUT",
    body: Buffer.from("not audio"),
  });
  assert.equal(response.status, 401);
  assert.equal(uploads, 0);
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("rejects a declared oversized upload before storage", async () => {
  let uploads = 0;
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: "c".repeat(48),
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" }),
      get: async () => null,
    },
    storage: {
      deleteExact: async () => undefined,
      upload: async () => { uploads += 1; throw new Error("should not upload"); },
    },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const status = await new Promise<number>((resolve, reject) => {
    const request = httpRequest({
      headers: { "content-length": String(MAX_UPLOAD_BYTES + 1) },
      host: "127.0.0.1",
      method: "PUT",
      path: `/easybell/recordings?token=${token}`,
      port: address.port,
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.once("error", reject);
    request.end();
  });
  assert.equal(status, 413);
  assert.equal(uploads, 0);
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("accepts an authenticated Easybell iOS POST upload", async () => {
  let uploaded = false;
  let queuedEndpoint = "";
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: "c".repeat(48),
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      enqueue: async (id, _dedupeKey, job) => {
        queuedEndpoint = job.endpointName;
        return { id, status: "QUEUED" };
      },
      get: async () => null,
    },
    storage: {
      deleteExact: async () => undefined,
      upload: async () => {
        uploaded = true;
        return {
          key: "temporary/easybell-recordings/v1/object.wav",
          versionId: "version-1",
          wav: {
            byteLength: 64_044,
            channels: 2,
            durationSeconds: 1,
            sampleRate: 16_000,
            sha256: "b".repeat(64),
          },
        };
      },
    },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/easybell/recordings?token=${token}`, {
    method: "POST",
    body: Buffer.from("mocked by storage"),
  });
  assert.equal(response.status, 202);
  assert.equal(uploaded, true);
  assert.equal(queuedEndpoint, "nand");
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("readiness reflects a live Redis dependency check", async () => {
  let redisReady = true;
  let retentionReady = true;
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: "c".repeat(48),
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => { if (!redisReady) throw new Error("redis unavailable"); },
      enqueue: async (id) => ({ id, status: "QUEUED" }),
      get: async () => null,
    },
    retentionReady: () => retentionReady,
    storage: {
      deleteExact: async () => undefined,
      upload: async () => { throw new Error("unused"); },
    },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/readyz`)).status, 200);
  redisReady = false;
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/readyz`)).status, 503);
  redisReady = true;
  retentionReady = false;
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/readyz`)).status, 503);
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("deduplicates a repeated upload and deletes its redundant S3 version", async () => {
  let deleted = "";
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: "c".repeat(48),
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async () => "ACCEPTED",
      assertReady: async () => undefined,
      enqueue: async () => ({ id: "d".repeat(64), status: "DUPLICATE" }),
      get: async () => null,
    },
    storage: {
      deleteExact: async (key, versionId) => { deleted = `${key}:${versionId}`; },
      upload: async () => ({
        key: "temporary/object.wav",
        versionId: "version-2",
        wav: {
          byteLength: 64_044,
          channels: 2,
          durationSeconds: 1,
          sampleRate: 16_000,
          sha256: "b".repeat(64),
        },
      }),
    },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/easybell/recordings?token=${token}`, {
    method: "PUT",
    body: Buffer.from("mocked by storage"),
  });
  assert.equal(response.status, 200);
  assert.equal(deleted, "temporary/object.wav:version-2");
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("durably accepts an authenticated Deepgram callback with matching duration", async () => {
  const callbackToken = "c".repeat(48);
  let acceptedStage = "";
  const callbackJob = {
    attempt: 0,
    byteLength: 64_044,
    callId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-08-27T10:00:00.000Z",
    durationSeconds: 1,
    endpointName: "nand" as const,
    extension: "employee-a",
    key: "temporary/easybell-recordings/v1/object.wav",
    revision: 2,
    stage: "AWAITING_TRANSCRIPT" as const,
    versionId: "version",
  };
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: callbackToken,
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async (_id, _expected, replacement) => {
        acceptedStage = replacement.stage;
        return "ACCEPTED";
      },
      assertReady: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" }),
      get: async () => callbackJob,
    },
    storage: { deleteExact: async () => undefined, upload: async () => { throw new Error("unused"); } },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const callbackJobId = "e".repeat(64);
  const signature = createHmac("sha256", callbackToken).update(callbackJobId).digest("hex");
  const response = await fetch(
    `http://127.0.0.1:${address.port}/deepgram/callback?job=${callbackJobId}&signature=${signature}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        metadata: { channels: 2, duration: 1, request_id: "11111111-1111-4111-8111-111111111111" },
        results: { channels: [
          { alternatives: [{ transcript: "a", words: [{ word: "a", start: 0, end: 0.1 }] }] },
          { alternatives: [{ transcript: "b", words: [{ word: "b", start: 0.2, end: 0.3 }] }] },
        ] },
      }),
    },
  );
  assert.equal(response.status, 202);
  assert.equal(acceptedStage, "TRANSCRIPT_READY");
  await new Promise<void>((resolve) => ingest.server.close(() => resolve()));
});

test("accepts valid callbacks with one speech channel or no recognized speech", async (t) => {
  const callbackToken = "c".repeat(48);
  const callbackJob = {
    attempt: 0,
    byteLength: 64_044,
    callId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-08-28T10:00:00.000Z",
    durationSeconds: 1,
    endpointName: "nand" as const,
    extension: "employee-a",
    key: "temporary/easybell-recordings/v1/object.wav",
    revision: 2,
    stage: "AWAITING_TRANSCRIPT" as const,
    versionId: "version",
  };
  let acceptedTurns = 0;
  const ingest = createIngestServer({
    config: {
      dedupePepper: "p".repeat(48),
      deepgramCallbackToken: callbackToken,
      endpoints: [endpoint],
      port: 0,
    },
    outbox: {
      acceptTranscript: async (_id, _expected, replacement) => {
        acceptedTurns = replacement.turns?.length ?? 0;
        return "ACCEPTED";
      },
      assertReady: async () => undefined,
      enqueue: async (id) => ({ id, status: "QUEUED" }),
      get: async () => callbackJob,
    },
    storage: { deleteExact: async () => undefined, upload: async () => { throw new Error("unused"); } },
  });
  await ingest.initialize();
  await new Promise<void>((resolve) => ingest.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => ingest.server.close(() => resolve())));
  const address = ingest.server.address();
  assert.ok(address && typeof address === "object");
  const callbackJobId = "f".repeat(64);
  const signature = createHmac("sha256", callbackToken).update(callbackJobId).digest("hex");
  for (const hasSpeech of [true, false]) {
    acceptedTurns = -1;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/deepgram/callback?job=${callbackJobId}&signature=${signature}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadata: { channels: 2, duration: 1, request_id: "11111111-1111-4111-8111-111111111111" },
          results: { channels: [
            { alternatives: [{ transcript: hasSpeech ? "alleen medewerker" : "", words: hasSpeech ? [
              { word: "alleen", start: 0, end: 0.1 },
              { word: "medewerker", start: 0.2, end: 0.3 },
            ] : [] }] },
            { alternatives: [{ transcript: "", words: [] }] },
          ] },
        }),
      },
    );
    assert.equal(response.status, 202);
    assert.equal(acceptedTurns, hasSpeech ? 1 : 0);
  }
});
