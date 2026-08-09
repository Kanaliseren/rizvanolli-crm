import assert from "node:assert/strict";
import test from "node:test";
import { Outbox } from "../src/outbox.js";

class FakeRedis {
  calls = [];
  evalResult = "QUEUED";
  waitResult = [1, 0];

  async eval(...args) {
    this.calls.push(["eval", ...args]);
    return this.evalResult;
  }

  async call(...args) {
    this.calls.push(["call", ...args]);
    return this.waitResult;
  }
}

const message = {
  id: "a".repeat(64),
  payloadJson: '{"subject":"Welcome"}',
  envelopeHash: "b".repeat(64),
  recipientCount: 1,
  attachmentCount: 0,
};

test("returns accepted only after Redis confirms AOF persistence", async () => {
  const redis = new FakeRedis();
  const result = await new Outbox(redis).enqueue(message, 123);
  assert.equal(result, "QUEUED");
  assert.equal(redis.calls[0][0], "eval");
  assert.deepEqual(redis.calls[1], ["call", "WAITAOF", 1, 0, 5000]);
});

test("fails SMTP durability when Redis cannot fsync", async () => {
  const redis = new FakeRedis();
  redis.waitResult = [0, 0];
  await assert.rejects(new Outbox(redis).enqueue(message), /durability confirmation failed/);
});

test("rejects a reused content id with a different envelope", async () => {
  const redis = new FakeRedis();
  redis.evalResult = "CONFLICT";
  await assert.rejects(new Outbox(redis).enqueue(message), /envelope conflict/);
});

test("operator retry and discard transitions require durable writes", async () => {
  const redis = new FakeRedis();
  const outbox = new Outbox(redis);
  await outbox.retryDeadLetter(message.id, 1_000_000);
  redis.evalResult = "DISCARDED";
  await outbox.discardDeadLetter(message.id);
  assert.equal(redis.calls.filter(([name]) => name === "eval").length, 2);
  assert.equal(redis.calls.filter(([name]) => name === "call").length, 2);
});

test("operator discard refuses queued and in-flight jobs", async () => {
  const redis = new FakeRedis();
  redis.evalResult = "NOT_DEAD";
  await assert.rejects(new Outbox(redis).discardDeadLetter(message.id), /NOT_DEAD/);
  assert.equal(redis.calls.some(([name]) => name === "call"), false);
});
