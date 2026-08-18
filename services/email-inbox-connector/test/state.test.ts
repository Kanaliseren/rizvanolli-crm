import assert from "node:assert/strict";
import { test } from "vitest";
import { EPOCH_TS } from "../src/emails.js";
import { InboxState } from "../src/state.js";

class FakePipeline {
  readonly keys: string[] = [];
  constructor(private readonly hashes: Map<string, Record<string, string>>) {}

  hgetall(key: string): this {
    this.keys.push(key);
    return this;
  }

  async exec(): Promise<[Error | null, unknown][]> {
    return this.keys.map((key) => [null, this.hashes.get(key) ?? {}]);
  }
}

class FakeRedis {
  calls: unknown[][] = [];
  evalResult: unknown = 1;
  waitResult: unknown = [1, 0];
  appendonly = "yes";
  maxmemoryPolicy = "noeviction";
  hashes = new Map<string, Record<string, string>>();
  strings = new Map<string, string>();
  sets = new Map<string, string[]>();
  zsets = new Map<string, string[]>();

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

  async hgetall(key: string) {
    this.calls.push(["hgetall", key]);
    return this.hashes.get(key) ?? {};
  }

  async hset(key: string, value: Record<string, string>) {
    this.calls.push(["hset", key, value]);
    this.hashes.set(key, { ...(this.hashes.get(key) ?? {}), ...value });
    return 1;
  }

  async get(key: string) {
    this.calls.push(["get", key]);
    return this.strings.get(key) ?? null;
  }

  async set(key: string, value: string) {
    this.calls.push(["set", key, value]);
    this.strings.set(key, value);
    return "OK";
  }

  async del(key: string) {
    this.calls.push(["del", key]);
    this.hashes.delete(key);
    return 1;
  }

  async smembers(key: string) {
    return this.sets.get(key) ?? [];
  }

  async zrange(key: string, _start: string, _stop: string) {
    return this.zsets.get(key) ?? [];
  }

  async zcard(key: string) {
    return (this.zsets.get(key) ?? []).length;
  }

  pipeline() {
    return new FakePipeline(this.hashes) as never;
  }
}

const PREFIX = "rizvanolli:email-inbox:v1";
const messageId = "11111111-1111-4111-8111-111111111111";

test("an absent cursor starts the loop from epoch", async () => {
  const redis = new FakeRedis();
  assert.deepEqual(await new InboxState(redis as never).getCursor(), {
    doneIdsAtTs: [],
    ts: EPOCH_TS,
  });
});

test("the cursor round-trips {ts, doneIdsAtTs} and is written durably", async () => {
  const redis = new FakeRedis();
  const state = new InboxState(redis as never);
  await state.setCursor({ doneIdsAtTs: ["a", "b"], ts: "2026-08-18T10:00:00.000Z" });
  assert.deepEqual(redis.hashes.get(`${PREFIX}:cursor`), {
    doneIdsAtTs: '["a","b"]',
    ts: "2026-08-18T10:00:00.000Z",
  });
  assert.deepEqual(redis.calls.at(-1), ["call", "WAITAOF", 1, 0, 5_000]);
  assert.deepEqual(await state.getCursor(), {
    doneIdsAtTs: ["a", "b"],
    ts: "2026-08-18T10:00:00.000Z",
  });
});

test("a corrupt done-set degrades to an empty set rather than throwing", async () => {
  const redis = new FakeRedis();
  redis.hashes.set(`${PREFIX}:cursor`, { doneIdsAtTs: "{", ts: "2026-08-18T10:00:00.000Z" });
  assert.deepEqual((await new InboxState(redis as never).getCursor()).doneIdsAtTs, []);
});

test("state changes are not acknowledged when AOF persistence is unconfirmed", async () => {
  const redis = new FakeRedis();
  redis.waitResult = [0, 0];
  await assert.rejects(
    new InboxState(redis as never).setCursor({ doneIdsAtTs: [], ts: EPOCH_TS }),
    /durability confirmation failed/,
  );
});

test("requires AOF and a non-evicting Redis policy", async () => {
  const redis = new FakeRedis();
  await new InboxState(redis as never).assertReady();
  redis.appendonly = "no";
  await assert.rejects(new InboxState(redis as never).assertReady(), /appendonly/);
  redis.appendonly = "yes";
  redis.maxmemoryPolicy = "allkeys-lru";
  await assert.rejects(new InboxState(redis as never).assertReady(), /noeviction/);
});

test("failure counters carry attempts and the first-failure instant", async () => {
  const redis = new FakeRedis();
  redis.evalResult = [3, "1000"];
  const failure = await new InboxState(redis as never).recordFailure(messageId, "network_error", 5_000);
  assert.deepEqual(failure, {
    attempts: 3,
    category: "network_error",
    firstFailedAt: 1_000,
    lastFailedAt: 5_000,
  });
  assert.equal(redis.calls[0]?.[3], `${PREFIX}:failure:${messageId}`);
});

test("quarantine records an ID, a category and timestamps only", async () => {
  const redis = new FakeRedis();
  await new InboxState(redis as never).quarantine(
    messageId,
    { attempts: 12, category: "graphql_error", firstFailedAt: 1_000, lastFailedAt: 2_000 },
    9_000,
  );
  const [name, script, keyCount, ...rest] = redis.calls[0] as [string, string, number, ...unknown[]];
  assert.equal(name, "eval");
  assert.equal(keyCount, 3);
  assert.equal(String(script).includes("ZADD"), true);
  assert.deepEqual(rest.slice(3), [messageId, "9000", "12", "graphql_error", "1000"]);
  assert.deepEqual(redis.calls.at(-1), ["call", "WAITAOF", 1, 0, 5_000]);
});

test("the quarantine list exposes metadata, never content", async () => {
  const redis = new FakeRedis();
  redis.zsets.set(`${PREFIX}:quarantine`, [messageId]);
  redis.hashes.set(`${PREFIX}:quarantine:${messageId}`, {
    attempts: "12",
    category: "invalid_response",
    firstFailedAt: "1000",
    quarantinedAt: "9000",
  });
  const entries = await new InboxState(redis as never).listQuarantine();
  assert.deepEqual(entries, [{
    attempts: 12,
    category: "invalid_response",
    firstFailedAt: 1_000,
    messageId,
    quarantinedAt: 9_000,
  }]);
  assert.equal(await new InboxState(redis as never).quarantineCount(), 1);
});

test("excluded IDs are the union of quarantined and operator-discarded messages", async () => {
  const redis = new FakeRedis();
  redis.zsets.set(`${PREFIX}:quarantine`, [messageId]);
  redis.sets.set(`${PREFIX}:discarded`, ["22222222-2222-4222-8222-222222222222"]);
  const excluded = await new InboxState(redis as never).excludedMessageIds();
  assert.equal(excluded.size, 2);
  assert.equal(excluded.has(messageId), true);
});

test("operator retry and discard refuse unknown quarantine entries", async () => {
  const redis = new FakeRedis();
  redis.evalResult = "NOT_FOUND";
  const state = new InboxState(redis as never);
  await assert.rejects(state.releaseQuarantined(messageId), /Quarantine retry refused/);
  await assert.rejects(state.discardQuarantined(messageId), /Quarantine discard refused/);
  redis.evalResult = "RELEASED";
  await state.releaseQuarantined(messageId);
  redis.evalResult = "DISCARDED";
  await state.discardQuarantined(messageId);
});

test("a spent FORCE_RECONCILE nonce is durably recorded and detectable", async () => {
  const redis = new FakeRedis();
  const state = new InboxState(redis as never);
  assert.equal(await state.isNonceSpent("2026-08-18-a"), false);
  await state.spendNonce("2026-08-18-a", 7_000);
  assert.equal(await state.isNonceSpent("2026-08-18-a"), true);
  assert.equal(await state.isNonceSpent("2026-08-19-b"), false);
});

test("a daily marker is claimable once per day", async () => {
  const redis = new FakeRedis();
  const state = new InboxState(redis as never);
  redis.evalResult = 1;
  assert.equal(await state.claimDailyMarker("daily-reconcile", "2026-08-18"), true);
  redis.evalResult = 0;
  assert.equal(await state.claimDailyMarker("daily-reconcile", "2026-08-18"), false);
});

test("scheduling a rescan forgets the cursor and stamps the rescan time", async () => {
  const redis = new FakeRedis();
  const state = new InboxState(redis as never);
  redis.hashes.set(`${PREFIX}:cursor`, { doneIdsAtTs: "[]", ts: "2026-08-18T10:00:00.000Z" });
  await state.recordRescan(4_000);
  assert.equal(await state.lastRescanAt(), 4_000);
  assert.deepEqual(await state.getCursor(), { doneIdsAtTs: [], ts: EPOCH_TS });
});
