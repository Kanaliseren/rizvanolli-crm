import type { Redis } from "ioredis";
import { recordingJobSchema, type RecordingJob } from "./job.js";

const PREFIX = "rizvanolli:easybell-recording-ingest:v2";
const RETENTION_SECONDS = 7 * 24 * 60 * 60;
const DEDUPE_SECONDS = 7 * 24 * 60 * 60;
export const LEASE_MS = 5 * 60_000;
const key = (kind: string, id = ""): string => `${PREFIX}:${kind}${id ? `:${id}` : ""}`;

const ENQUEUE = `
local existing = redis.call('GET', KEYS[1])
if existing then return {'DUPLICATE', existing} end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
redis.call('ZADD', KEYS[3], ARGV[5], ARGV[1])
return {'QUEUED', ARGV[1]}
`;

const CLAIM = `
for _ = 1, 20 do
  local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)
  if #ids == 0 then return nil end
  local id = ids[1]
  if redis.call('EXISTS', KEYS[2] .. id) == 0 then
    redis.call('ZREM', KEYS[1], id)
  else
    local leased = redis.call('SET', KEYS[3] .. id, ARGV[2], 'PX', ARGV[3], 'NX')
    if leased then
      redis.call('ZADD', KEYS[1], tonumber(ARGV[1]) + tonumber(ARGV[3]), id)
      return {id, redis.call('GET', KEYS[2] .. id)}
    end
    local ttl = redis.call('PTTL', KEYS[3] .. id)
    redis.call('ZADD', KEYS[1], tonumber(ARGV[1]) + math.max(ttl, 1000), id)
  end
end
return nil
`;

const SAVE = `
if redis.call('GET', KEYS[3]) ~= ARGV[1] then return 'LEASE_LOST' end
local current = cjson.decode(redis.call('GET', KEYS[1]))
if tonumber(current.revision) ~= tonumber(ARGV[2]) then return 'STALE' end
local replacement = cjson.decode(ARGV[3])
if tonumber(replacement.revision) ~= tonumber(ARGV[2]) + 1 then return 'BAD_REVISION' end
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
redis.call('DEL', KEYS[3])
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[6])
return 'SAVED'
`;

const RENEW = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])
`;

const CHECKPOINT = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 'LEASE_LOST' end
local current = cjson.decode(redis.call('GET', KEYS[1]))
if tonumber(current.revision) ~= tonumber(ARGV[2]) then return 'STALE' end
local replacement = cjson.decode(ARGV[3])
if tonumber(replacement.revision) ~= tonumber(ARGV[2]) + 1 then return 'BAD_REVISION' end
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
return 'CHECKPOINTED'
`;

const COMPLETE = `
if redis.call('GET', KEYS[3]) ~= ARGV[1] then return 'LEASE_LOST' end
local current = cjson.decode(redis.call('GET', KEYS[1]))
if tonumber(current.revision) ~= tonumber(ARGV[2]) then return 'STALE' end
redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[3])
redis.call('ZREM', KEYS[2], ARGV[3])
return 'COMPLETED'
`;

const FAIL = `
if redis.call('GET', KEYS[3]) ~= ARGV[1] then return 'LEASE_LOST' end
local current = cjson.decode(redis.call('GET', KEYS[1]))
if tonumber(current.revision) ~= tonumber(ARGV[2]) then return 'STALE' end
local replacement = cjson.decode(ARGV[3])
if tonumber(replacement.revision) ~= tonumber(ARGV[2]) + 1 then return 'BAD_REVISION' end
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
redis.call('DEL', KEYS[3])
redis.call('ZREM', KEYS[2], ARGV[5])
redis.call('ZADD', KEYS[4], ARGV[6], ARGV[5])
return 'FAILED'
`;

const ACCEPT_CALLBACK = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'NOT_FOUND' end
local current = cjson.decode(raw)
if tonumber(current.revision) ~= tonumber(ARGV[1]) then return 'STALE' end
if current.stage ~= 'TRANSCRIPTION_SUBMITTING' and current.stage ~= 'AWAITING_TRANSCRIPT' then
  if current.stage == 'TRANSCRIPT_READY' or current.stage == 'AWAITING_CHANNEL_MAPPING' or current.stage == 'SUMMARIZING' or current.stage == 'SUMMARY_IN_FLIGHT' or current.stage == 'UPDATING_TWENTY' or current.stage == 'DELETING_AUDIO' then return 'DUPLICATE' end
  return 'INVALID_STAGE'
end
local replacement = cjson.decode(ARGV[2])
if tonumber(replacement.revision) ~= tonumber(ARGV[1]) + 1 then return 'BAD_REVISION' end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
redis.call('DEL', KEYS[3])
redis.call('ZADD', KEYS[2], ARGV[4], ARGV[5])
return 'ACCEPTED'
`;

const QUARANTINE = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('DEL', KEYS[2])
redis.call('ZADD', KEYS[3], ARGV[2], ARGV[1])
return 1
`;

const RETRY_FAILED = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'NOT_FOUND' end
local current = cjson.decode(raw)
if current.stage ~= 'FAILED' or tonumber(current.revision) ~= tonumber(ARGV[1]) then return 'STALE' end
local replacement = cjson.decode(ARGV[2])
if tonumber(replacement.revision) ~= tonumber(ARGV[1]) + 1 then return 'BAD_REVISION' end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
redis.call('ZREM', KEYS[3], ARGV[4])
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[4])
return 'QUEUED'
`;

type RedisClient = Pick<Redis, "call" | "config" | "eval" | "get" | "ping" | "set" | "zrange">;

export interface ClaimedJob {
  id: string;
  job: RecordingJob;
  leaseOwner: string;
}

export interface FailedJobSummary {
  attempt: number;
  category: string;
  createdAt: string;
  id: string;
  resumeStage: string;
}

export class RecordingOutbox {
  constructor(private readonly redis: RedisClient) {}

  async assertReady(): Promise<void> {
    if ((await this.redis.ping()) !== "PONG") throw new Error("Redis unavailable");
    const aof = await this.redis.config("GET", "appendonly");
    if (!Array.isArray(aof) || aof.at(-1) !== "yes") throw new Error("Redis AOF is required");
    const policy = await this.redis.config("GET", "maxmemory-policy");
    if (!Array.isArray(policy) || policy.at(-1) !== "noeviction") throw new Error("Redis noeviction is required");
  }

  async durableWrite(): Promise<void> {
    const result = await this.redis.call("WAITAOF", 1, 0, 5_000);
    if (!Array.isArray(result) || Number(result[0]) < 1) throw new Error("Redis AOF durability confirmation failed");
  }

  async enqueue(id: string, dedupeKey: string, job: RecordingJob, now = Date.now()): Promise<{ id: string; status: "QUEUED" | "DUPLICATE" }> {
    assertId(id);
    assertDedupeKey(dedupeKey);
    const result = await this.redis.eval(
      ENQUEUE,
      3,
      key("dedupe", dedupeKey),
      key("job", id),
      key("ready"),
      id,
      String(DEDUPE_SECONDS),
      serialize(job),
      String(RETENTION_SECONDS),
      String(now),
    );
    const parsed = parsePair(result);
    if (parsed[0] !== "QUEUED" && parsed[0] !== "DUPLICATE") throw new Error("Unexpected enqueue result");
    assertId(parsed[1]);
    await this.durableWrite();
    return { id: parsed[1], status: parsed[0] };
  }

  async claim(leaseOwner: string, now = Date.now()): Promise<ClaimedJob | null> {
    assertLeaseOwner(leaseOwner);
    const result = await this.redis.eval(
      CLAIM,
      3,
      key("ready"),
      `${key("job")}:`,
      `${key("lease")}:`,
      String(now),
      leaseOwner,
      String(LEASE_MS),
    );
    if (result === null) return null;
    const [id, payload] = parsePair(result);
    assertId(id);
    try {
      return { id, job: parseJob(payload), leaseOwner };
    } catch (error) {
      await this.quarantineCorrupt(id, now);
      throw error;
    }
  }

  async renew(claimed: ClaimedJob): Promise<void> {
    const result = await this.redis.eval(RENEW, 1, key("lease", claimed.id), claimed.leaseOwner, String(LEASE_MS));
    if (Number(result) !== 1) throw new Error("Lease lost");
  }

  async checkpoint(claimed: ClaimedJob, next: RecordingJob): Promise<void> {
    const replacement = { ...next, revision: claimed.job.revision + 1 };
    const result = await this.redis.eval(
      CHECKPOINT,
      2,
      key("job", claimed.id),
      key("lease", claimed.id),
      claimed.leaseOwner,
      String(claimed.job.revision),
      serialize(replacement),
      String(remainingSeconds(next.createdAt)),
    );
    if (result !== "CHECKPOINTED") throw new Error(`In-flight checkpoint refused: ${String(result)}`);
    await this.durableWrite();
    claimed.job = replacement;
  }

  async save(claimed: ClaimedJob, next: RecordingJob, nextAt: number): Promise<void> {
    const replacement = { ...next, revision: claimed.job.revision + 1 };
    const result = await this.redis.eval(
      SAVE,
      3,
      key("job", claimed.id),
      key("ready"),
      key("lease", claimed.id),
      claimed.leaseOwner,
      String(claimed.job.revision),
      serialize(replacement),
      String(remainingSeconds(next.createdAt)),
      String(nextAt),
      claimed.id,
    );
    if (result !== "SAVED") throw new Error(`Checkpoint refused: ${String(result)}`);
    await this.durableWrite();
  }

  async complete(claimed: ClaimedJob): Promise<void> {
    const result = await this.redis.eval(
      COMPLETE,
      3,
      key("job", claimed.id),
      key("ready"),
      key("lease", claimed.id),
      claimed.leaseOwner,
      String(claimed.job.revision),
      claimed.id,
    );
    if (result !== "COMPLETED") throw new Error(`Completion refused: ${String(result)}`);
    await this.durableWrite();
  }

  async fail(claimed: ClaimedJob, failed: RecordingJob, category: string, now = Date.now()): Promise<void> {
    const replacement = {
      ...failed,
      failureCategory: category,
      resumeStage: failed.stage === "FAILED" ? failed.resumeStage : failed.stage,
      revision: claimed.job.revision + 1,
      stage: "FAILED" as const,
    };
    const result = await this.redis.eval(
      FAIL,
      4,
      key("job", claimed.id),
      key("ready"),
      key("lease", claimed.id),
      key("failed"),
      claimed.leaseOwner,
      String(claimed.job.revision),
      serialize(replacement),
      String(remainingSeconds(failed.createdAt)),
      claimed.id,
      String(now),
    );
    if (result !== "FAILED") throw new Error(`Failure checkpoint refused: ${String(result)}`);
    await this.durableWrite();
  }

  /**
   * Durable per-Call ownership. Two uploads can select the same unclaimed Call before either has
   * marked it in Twenty; the first job to reserve the Call id here owns it for the retention
   * window, and a retry of that same job keeps its reservation.
   */
  async reserveCall(callId: string, jobId: string): Promise<boolean> {
    assertId(jobId);
    const reservationKey = key("call", callId);
    const result = await this.redis.set(reservationKey, jobId, "EX", RETENTION_SECONDS, "NX");
    if (result === "OK") {
      await this.durableWrite();
      return true;
    }
    return (await this.redis.get(reservationKey)) === jobId;
  }

  async get(id: string): Promise<RecordingJob | null> {
    assertId(id);
    const payload = await this.redis.get(key("job", id));
    return payload === null ? null : parseJob(payload);
  }

  async acceptTranscript(id: string, expected: RecordingJob, replacement: RecordingJob, now = Date.now()): Promise<"ACCEPTED" | "DUPLICATE"> {
    assertId(id);
    const next = { ...replacement, revision: expected.revision + 1 };
    const result = await this.redis.eval(
      ACCEPT_CALLBACK,
      3,
      key("job", id),
      key("ready"),
      key("lease", id),
      String(expected.revision),
      serialize(next),
      String(remainingSeconds(expected.createdAt)),
      String(now),
      id,
    );
    if (result === "DUPLICATE") return "DUPLICATE";
    if (result !== "ACCEPTED") throw new Error(`Callback refused: ${String(result)}`);
    await this.durableWrite();
    return "ACCEPTED";
  }

  async listFailed(): Promise<FailedJobSummary[]> {
    const ids = await this.redis.zrange(key("failed"), "0", "-1");
    const results: FailedJobSummary[] = [];
    for (const id of ids) {
      const job = await this.get(id);
      if (!job || job.stage !== "FAILED" || !job.resumeStage) continue;
      results.push({ attempt: job.attempt, category: job.failureCategory ?? "unknown", createdAt: job.createdAt, id, resumeStage: job.resumeStage });
    }
    return results;
  }

  async retryFailed(id: string, now = Date.now()): Promise<void> {
    const job = await this.get(id);
    if (!job || job.stage !== "FAILED" || !job.resumeStage) throw new Error("Failed job not found");
    if (Date.parse(job.createdAt) + RETENTION_SECONDS * 1_000 <= now) throw new Error("Failed job expired");
    const replacement: RecordingJob = {
      ...job,
      attempt: 0,
      failureCategory: undefined,
      resumeStage: undefined,
      revision: job.revision + 1,
      stage: job.resumeStage === "SUMMARY_IN_FLIGHT" ? "SUMMARIZING" : job.resumeStage,
    };
    const result = await this.redis.eval(
      RETRY_FAILED,
      3,
      key("job", id),
      key("ready"),
      key("failed"),
      String(job.revision),
      serialize(replacement),
      String(remainingSeconds(job.createdAt)),
      id,
      String(now),
    );
    if (result !== "QUEUED") throw new Error(`Failed retry refused: ${String(result)}`);
    await this.durableWrite();
  }

  private async quarantineCorrupt(id: string, now: number): Promise<void> {
    await this.redis.eval(QUARANTINE, 3, key("ready"), key("lease", id), key("corrupt"), id, String(now));
    await this.durableWrite();
  }
}

function serialize(job: RecordingJob): string {
  return JSON.stringify(recordingJobSchema.parse(job));
}

function parseJob(payload: string): RecordingJob {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    throw new Error("Invalid stored job JSON");
  }
  const parsed = recordingJobSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid stored job state");
  return parsed.data;
}

function parsePair(value: unknown): [string, string] {
  if (!Array.isArray(value) || value.length !== 2 || value.some((item) => typeof item !== "string")) throw new Error("Invalid Redis response");
  return value as [string, string];
}

function remainingSeconds(createdAt: string): number {
  return Math.max(1, Math.floor((Date.parse(createdAt) + RETENTION_SECONDS * 1_000 - Date.now()) / 1_000));
}

function assertId(value: string): void {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid job ID");
}

function assertDedupeKey(value: string): void {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid dedupe key");
}

function assertLeaseOwner(value: string): void {
  if (!/^[a-f0-9-]{36}$/.test(value)) throw new Error("Invalid lease owner");
}
