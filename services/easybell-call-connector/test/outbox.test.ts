import assert from "node:assert/strict";
import test from "node:test";
import { CallOutbox } from "../src/outbox.js";
import type { FinalizedCallEnvelope } from "../src/calls.js";

const external = ["+1", "202", "555", "0123"].join("");

class FakeRedis {
  calls: unknown[][] = [];
  evalResult: unknown = "QUEUED";
  waitResult: unknown = [1, 0];
  appendonly = "yes";
  maxmemoryPolicy = "noeviction";

  async eval(...args: unknown[]) {
    this.calls.push(["eval", ...args]);
    return this.evalResult;
  }

  async call(...args: unknown[]) {
    this.calls.push(["call", ...args]);
    return this.waitResult;
  }

  async ping() {
    return "PONG";
  }

  async config(_command: string, setting: string) {
    const value = setting === "appendonly" ? this.appendonly : this.maxmemoryPolicy;
    return [setting, value];
  }
}

const envelope: FinalizedCallEnvelope = {
  answeredAt: null,
  direction: "INBOUND",
  durationSeconds: 10,
  endedAt: "2026-08-14T12:00:10.000Z",
  externalPhoneE164: external,
  internalExtension: "101",
  providerCallId: "opaque-provider-id",
  providerCallKey: "a".repeat(64),
  startedAt: "2026-08-14T12:00:00.000Z",
  status: "UNANSWERED",
  summary: "Inbound unanswered call",
};

test("accepts a finalized call only after Redis confirms AOF persistence", async () => {
  const redis = new FakeRedis();
  const result = await new CallOutbox(redis as never).enqueue(envelope, 123);
  assert.equal(result, "QUEUED");
  assert.equal(redis.calls[0]?.[0], "eval");
  assert.deepEqual(redis.calls[1], ["call", "WAITAOF", 1, 0, 5_000]);
  const serialized = String(redis.calls[0]?.[6]);
  assert.equal(JSON.parse(serialized).externalPhoneE164, external);
});

test("does not acknowledge enqueue when AOF persistence is unconfirmed", async () => {
  const redis = new FakeRedis();
  redis.waitResult = [0, 0];
  await assert.rejects(new CallOutbox(redis as never).enqueue(envelope), /durability confirmation failed/);
});

test("requires AOF and a non-evicting Redis policy", async () => {
  const redis = new FakeRedis();
  await new CallOutbox(redis as never).assertReady();

  redis.appendonly = "no";
  await assert.rejects(new CallOutbox(redis as never).assertReady(), /appendonly/);
  redis.appendonly = "yes";
  redis.maxmemoryPolicy = "allkeys-lru";
  await assert.rejects(new CallOutbox(redis as never).assertReady(), /noeviction/);
});

test("rejects a provider key reused with a different normalized envelope", async () => {
  const redis = new FakeRedis();
  redis.evalResult = "CONFLICT";
  await assert.rejects(new CallOutbox(redis as never).enqueue(envelope), /payload conflict/);
});

test("operator retry and discard transitions require durable writes", async () => {
  const redis = new FakeRedis();
  redis.evalResult = "QUEUED";
  const outbox = new CallOutbox(redis as never);
  await outbox.retryDeadLetter(envelope.providerCallKey, 1_000_000);
  redis.evalResult = "DISCARDED";
  await outbox.discardDeadLetter(envelope.providerCallKey);
  assert.equal(redis.calls.filter(([name]) => name === "eval").length, 2);
  assert.equal(redis.calls.filter(([name]) => name === "call").length, 2);
});
