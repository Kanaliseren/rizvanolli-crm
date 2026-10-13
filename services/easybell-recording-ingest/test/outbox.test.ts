import assert from "node:assert/strict";
import test from "node:test";
import { RecordingOutbox } from "../src/outbox.js";
import type { RecordingJob } from "../src/job.js";

const id = "a".repeat(64);
const leaseOwner = "11111111-1111-4111-8111-111111111111";
const job: RecordingJob = {
  attempt: 0,
  byteLength: 64_044,
  createdAt: "2026-08-27T10:00:00.000Z",
  durationSeconds: 1,
  endpointName: "nand",
  extension: "employee-a",
  key: "temporary/easybell-recordings/v1/object.wav",
  revision: 0,
  stage: "UPLOADED",
  versionId: "version",
};

class FakeRedis {
  evalResults: unknown[] = [];
  evalScripts: string[] = [];
  getValue: string | null = null;
  setCalls: unknown[][] = [];
  setResult: "OK" | null = "OK";
  waitAofCalls = 0;
  async ping() { return "PONG"; }
  async config(_command: string, name: string) { return [name, name === "appendonly" ? "yes" : "noeviction"]; }
  async call() { this.waitAofCalls += 1; return [1, 0]; }
  async get() { return this.getValue; }
  async set(...args: unknown[]) { this.setCalls.push(args); return this.setResult; }
  async zrange() { return [id]; }
  async eval(script: string) {
    this.evalScripts.push(script);
    return this.evalResults.shift();
  }
}

test("claims with an owner lease and rejects a stale CAS save", async () => {
  const redis = new FakeRedis();
  redis.evalResults.push([id, JSON.stringify(job)], "STALE");
  const outbox = new RecordingOutbox(redis);
  const claimed = await outbox.claim(leaseOwner, Date.parse(job.createdAt));
  assert.ok(claimed);
  await assert.rejects(outbox.save(claimed, { ...job, stage: "TRANSCRIBING" }, Date.now()), /STALE/);
  assert.match(redis.evalScripts[0] ?? "", /PX/);
  assert.match(redis.evalScripts[1] ?? "", /current\.revision/);
});

test("durably checkpoints an external call in flight while retaining its owner lease", async () => {
  const redis = new FakeRedis();
  redis.evalResults.push("CHECKPOINTED", undefined);
  const outbox = new RecordingOutbox(redis);
  const claimed = { id, job, leaseOwner };
  await outbox.checkpoint(claimed, { ...job, stage: "SUMMARY_IN_FLIGHT" });
  assert.equal(claimed.job.stage, "SUMMARY_IN_FLIGHT");
  assert.equal(claimed.job.revision, 1);
  assert.match(redis.evalScripts[0] ?? "", /CHECKPOINTED/);
  assert.doesNotMatch(redis.evalScripts[0] ?? "", /ZADD/);
});

test("quarantines malformed stored state instead of looping it", async () => {
  const redis = new FakeRedis();
  redis.evalResults.push([id, "not-json"], 1, undefined);
  const outbox = new RecordingOutbox(redis);
  await assert.rejects(outbox.claim(leaseOwner), /Invalid stored job JSON/);
  assert.match(redis.evalScripts[1] ?? "", /ZREM/);
});

test("operator retry resumes a retained failed job through a CAS transition", async () => {
  const redis = new FakeRedis();
  redis.getValue = JSON.stringify({ ...job, failureCategory: "temporary", resumeStage: "UPLOADED", stage: "FAILED" });
  redis.evalResults.push("QUEUED", undefined);
  const outbox = new RecordingOutbox(redis);
  await outbox.retryFailed(id, Date.parse(job.createdAt) + 1_000);
  assert.match(redis.evalScripts[0] ?? "", /current\.stage ~= 'FAILED'/);
});

test("reserves a Call for exactly one job, durably, and keeps it for that job's retries", async () => {
  const redis = new FakeRedis();
  const outbox = new RecordingOutbox(redis as never);
  assert.equal(await outbox.reserveCall("11111111-1111-4111-8111-111111111111", id), true);
  const [reservationKey, owner, ...options] = redis.setCalls[0] ?? [];
  assert.match(String(reservationKey), /:call:11111111-1111-4111-8111-111111111111$/);
  assert.equal(owner, id);
  assert.deepEqual(options, ["EX", 7 * 24 * 60 * 60, "NX"]);
  assert.equal(redis.waitAofCalls, 1);

  redis.setResult = null;
  redis.getValue = id;
  assert.equal(await outbox.reserveCall("11111111-1111-4111-8111-111111111111", id), true);
  redis.getValue = "b".repeat(64);
  assert.equal(await outbox.reserveCall("11111111-1111-4111-8111-111111111111", id), false);
});
