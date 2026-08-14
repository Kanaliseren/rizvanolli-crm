import assert from "node:assert/strict";
import test from "node:test";
import type { FinalizedCallEnvelope } from "../src/calls.js";
import type { OutboxJob } from "../src/outbox.js";
import { TwentyRequestError } from "../src/twenty.js";
import { CallDeliveryWorker } from "../src/worker.js";

const external = ["+1", "202", "555", "0123"].join("");

const envelope: FinalizedCallEnvelope = {
  answeredAt: null,
  direction: "OUTBOUND",
  durationSeconds: 5,
  endedAt: "2026-08-14T12:00:05.000Z",
  externalPhoneE164: external,
  internalExtension: "101",
  providerCallId: "opaque-provider-id",
  providerCallKey: "a".repeat(64),
  startedAt: "2026-08-14T12:00:00.000Z",
  status: "UNANSWERED",
  summary: "Outbound unanswered call",
};

function job(now = Date.now()): OutboxJob {
  return {
    attempt: "0",
    createdAt: String(now),
    id: envelope.providerCallKey,
    payload: JSON.stringify(envelope),
    payloadHash: "b".repeat(64),
    status: "sending",
  };
}

test("worker completes a synchronized Call", async () => {
  let completed = false;
  const worker = new CallDeliveryWorker({
    outbox: {
      async claim() { return job(); },
      async complete() { completed = true; },
      async deadLetter() {},
      async retry() {},
    },
    synchronizer: { async synchronize() { return "created" as const; } },
    writeLog() {},
  });
  assert.equal(await worker.processOne(), true);
  assert.equal(completed, true);
});

test("worker retries transient failures and dead-letters permanent failures", async () => {
  const transitions: string[] = [];
  const outbox = {
    async claim() { return job(); },
    async complete() {},
    async deadLetter() { transitions.push("dead"); },
    async retry() { transitions.push("retry"); },
  };
  const transient = new CallDeliveryWorker({
    outbox,
    random: () => 0.5,
    synchronizer: { async synchronize() { throw new TwentyRequestError("http_503", true); } },
    writeLog() {},
  });
  await transient.processOne();
  const permanent = new CallDeliveryWorker({
    outbox,
    synchronizer: { async synchronize() { throw new TwentyRequestError("duplicate_provider_key", false); } },
    writeLog() {},
  });
  await permanent.processOne();
  assert.deepEqual(transitions, ["retry", "dead"]);
});

test("worker does not resynchronize immediately after an unconfirmed completion write", async () => {
  let synchronizations = 0;
  let retries = 0;
  const worker = new CallDeliveryWorker({
    outbox: {
      async claim() { return job(); },
      async complete() { throw new Error("simulated AOF acknowledgement failure"); },
      async deadLetter() {},
      async retry() { retries += 1; },
    },
    synchronizer: {
      async synchronize() {
        synchronizations += 1;
        return "updated" as const;
      },
    },
    writeLog() {},
  });
  await worker.processOne();
  assert.equal(synchronizations, 1);
  assert.equal(retries, 0);
});
