import assert from "node:assert/strict";
import test from "node:test";
import { DeliveryWorker } from "../src/worker.js";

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
    apiKey: "secret",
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
    apiKey: "secret",
    outbox,
    random: () => 0.5,
    writeLog() {},
    fetchImpl: async () => new Response('{"name":"rate_limit_exceeded"}', { status: 429 }),
  });
  await transient.processOne();
  const permanent = new DeliveryWorker({
    apiKey: "secret",
    outbox,
    writeLog() {},
    fetchImpl: async () => new Response('{"name":"validation_error"}', { status: 422 }),
  });
  await permanent.processOne();
  assert.equal(transitions[0][0], "retry");
  assert.equal(transitions[1][0], "dead");
});
