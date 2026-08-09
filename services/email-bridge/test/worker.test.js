import assert from "node:assert/strict";
import test from "node:test";
import { DeliveryWorker } from "../src/worker.js";

const TEST_API_TOKEN = "test-only-resend-token-not-a-credential";

const job = {
  id: "abc",
  attempt: "0",
  attachments: "0",
  recipients: "1",
  createdAt: String(Date.now()),
  payload: "{}",
};

test("worker completes accepted messages", async () => {
  let completed = false;
  const outbox = {
    async claim() {
      return job;
    },
    async complete() {
      completed = true;
    },
  };
  const worker = new DeliveryWorker({
    apiKey: TEST_API_TOKEN,
    outbox,
    writeLog() {},
    fetchImpl: async () => new Response('{"id":"provider"}', { status: 200 }),
  });
  assert.equal(await worker.processOne(), true);
  assert.equal(completed, true);
});

test("worker queues transient failures and dead-letters permanent failures", async () => {
  const transitions = [];
  const outbox = {
    async claim() {
      return job;
    },
    async retry(_job, state) {
      transitions.push(["retry", state]);
    },
    async deadLetter(_job, state) {
      transitions.push(["dead", state]);
    },
  };
  const transient = new DeliveryWorker({
    apiKey: TEST_API_TOKEN,
    outbox,
    random: () => 0.5,
    writeLog() {},
    fetchImpl: async () => new Response('{"name":"rate_limit_exceeded"}', { status: 429 }),
  });
  await transient.processOne();
  const permanent = new DeliveryWorker({
    apiKey: TEST_API_TOKEN,
    outbox,
    writeLog() {},
    fetchImpl: async () => new Response('{"name":"validation_error"}', { status: 422 }),
  });
  await permanent.processOne();
  assert.equal(transitions[0][0], "retry");
  assert.equal(transitions[1][0], "dead");
});

test("worker never calls Resend after the idempotency window", async () => {
  let providerCalls = 0;
  let deadCategory;
  const now = Date.now();
  const outbox = {
    async claim() {
      return { ...job, createdAt: String(now - 24 * 60 * 60 * 1000) };
    },
    async deadLetter(_job, state) {
      deadCategory = state.category;
    },
  };
  const worker = new DeliveryWorker({
    apiKey: TEST_API_TOKEN,
    outbox,
    writeLog() {},
    fetchImpl: async () => {
      providerCalls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  await worker.processOne(now);
  assert.equal(providerCalls, 0);
  assert.equal(deadCategory, "idempotency_expired");
});

test("worker does not recreate or resend a provider-accepted job when completion is unconfirmed", async () => {
  let retries = 0;
  let providerCalls = 0;
  const outbox = {
    async claim() {
      return job;
    },
    async complete() {
      throw new Error("test-only AOF acknowledgement failure");
    },
    async retry() {
      retries += 1;
    },
  };
  const worker = new DeliveryWorker({
    apiKey: TEST_API_TOKEN,
    outbox,
    writeLog() {},
    fetchImpl: async () => {
      providerCalls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  await worker.processOne();
  assert.equal(providerCalls, 1);
  assert.equal(retries, 0);
});
