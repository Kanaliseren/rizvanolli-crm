import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import type { FinalizedCallEnvelope } from "./calls.js";

const PREFIX = "rizvanolli:easybell-call-connector:v1";
const RETENTION_SECONDS = 7 * 24 * 60 * 60;
const MAX_RETRY_AGE_MS = 6 * 24 * 60 * 60 * 1_000;

const key = (kind: string, id = "") => `${PREFIX}:${kind}${id ? `:${id}` : ""}`;

const ENQUEUE = `
local existing = redis.call('GET', KEYS[1])
if existing and existing ~= ARGV[2] then return 'CONFLICT' end
if existing then return 'DUPLICATE' end
redis.call('HSET', KEYS[2],
  'payload', ARGV[1], 'payloadHash', ARGV[2], 'createdAt', ARGV[3],
  'attempt', '0', 'status', 'queued')
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[4])
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[5])
return 'QUEUED'
`;

const CLAIM = `
local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
for _, id in ipairs(expired) do
  redis.call('ZREM', KEYS[2], id)
  if redis.call('EXISTS', KEYS[3] .. id) == 1 then redis.call('ZADD', KEYS[1], ARGV[1], id) end
end
redis.call('ZREMRANGEBYSCORE', KEYS[4], '-inf', ARGV[3])
local id = nil
while not id do
  local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)
  if #ids == 0 then return nil end
  if redis.call('EXISTS', KEYS[3] .. ids[1]) == 1 then
    id = ids[1]
  else
    redis.call('ZREM', KEYS[1], ids[1])
  end
end
redis.call('ZREM', KEYS[1], id)
redis.call('ZADD', KEYS[2], ARGV[2], id)
redis.call('HSET', KEYS[3] .. id, 'status', 'sending')
return {id, unpack(redis.call('HGETALL', KEYS[3] .. id))}
`;

const SUCCESS = `
local payloadHash = redis.call('HGET', KEYS[1], 'payloadHash')
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('SET', KEYS[3], payloadHash, 'EX', ARGV[2])
return 1
`;

const RETRY = `
redis.call('HSET', KEYS[1], 'attempt', ARGV[2], 'status', 'queued', 'lastError', ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZADD', KEYS[3], ARGV[5], ARGV[1])
return 1
`;

const DEAD = `
redis.call('HSET', KEYS[1], 'attempt', ARGV[2], 'status', 'dead', 'lastError', ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZADD', KEYS[3], ARGV[5], ARGV[1])
return 1
`;

const ADMIN_RETRY = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 'NOT_FOUND' end
if redis.call('HGET', KEYS[1], 'status') ~= 'dead' then return 'NOT_DEAD' end
local created = tonumber(redis.call('HGET', KEYS[1], 'createdAt'))
if not created or created < tonumber(ARGV[2]) then return 'EXPIRED' end
redis.call('HSET', KEYS[1], 'attempt', '0', 'status', 'queued', 'lastError', '')
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[1])
return 'QUEUED'
`;

const ADMIN_DISCARD = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 'NOT_FOUND' end
if redis.call('HGET', KEYS[1], 'status') ~= 'dead' then return 'NOT_DEAD' end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 'DISCARDED'
`;

type RedisClient = Pick<
  Redis,
  "call" | "config" | "eval" | "ping" | "pipeline" | "zrange" | "zrem"
>;

export interface OutboxJob {
  attempt: string;
  createdAt: string;
  id: string;
  payload: string;
  payloadHash: string;
  status: string;
  lastError?: string;
}

export interface DeadLetter {
  attempt: number;
  category: string;
  createdAt: number;
  id: string;
}

export class CallOutbox {
  constructor(private readonly redis: RedisClient) {}

  async durableWrite(): Promise<void> {
    const result = await this.redis.call("WAITAOF", 1, 0, 5_000);
    const localFsyncs = Array.isArray(result) ? Number(result[0]) : 0;
    if (localFsyncs < 1) throw new Error("Redis AOF durability confirmation failed");
  }

  async assertReady(): Promise<void> {
    if ((await this.redis.ping()) !== "PONG") throw new Error("Redis is unavailable");
    const aofEnabled = await this.redis.config("GET", "appendonly");
    if (!Array.isArray(aofEnabled) || aofEnabled.at(-1) !== "yes") {
      throw new Error("Redis appendonly must be enabled");
    }
    const maxmemoryPolicy = await this.redis.config("GET", "maxmemory-policy");
    if (!Array.isArray(maxmemoryPolicy) || maxmemoryPolicy.at(-1) !== "noeviction") {
      throw new Error("Redis maxmemory-policy must be noeviction");
    }
  }

  async enqueue(envelope: FinalizedCallEnvelope, now = Date.now()): Promise<"QUEUED" | "DUPLICATE"> {
    assertJobId(envelope.providerCallKey);
    const payload = JSON.stringify(envelope);
    const payloadHash = createHash("sha256").update(payload).digest("hex");
    const result = await this.redis.eval(
      ENQUEUE,
      3,
      key("dedupe", envelope.providerCallKey),
      key("call", envelope.providerCallKey),
      key("ready"),
      payload,
      payloadHash,
      String(now),
      String(RETENTION_SECONDS),
      envelope.providerCallKey,
    );
    await this.durableWrite();
    if (result === "CONFLICT") throw new Error("Provider-key payload conflict");
    if (result !== "QUEUED" && result !== "DUPLICATE") throw new Error("Unexpected Redis enqueue result");
    return result;
  }

  async claim(now = Date.now()): Promise<OutboxJob | null> {
    const values = await this.redis.eval(
      CLAIM,
      4,
      key("ready"),
      key("inflight"),
      `${key("call")}:`,
      key("dead"),
      String(now),
      String(now + 60_000),
      String(now - RETENTION_SECONDS * 1_000),
    );
    return values === null ? null : parseJob(values);
  }

  async complete(job: OutboxJob): Promise<void> {
    await this.redis.eval(
      SUCCESS,
      3,
      key("call", job.id),
      key("inflight"),
      key("dedupe", job.id),
      job.id,
      String(RETENTION_SECONDS),
    );
    await this.durableWrite();
  }

  async retry(
    job: OutboxJob,
    state: { attempt: number; category: string; nextAt: number; now?: number },
  ): Promise<void> {
    const now = state.now ?? Date.now();
    await this.redis.eval(
      RETRY,
      3,
      key("call", job.id),
      key("inflight"),
      key("ready"),
      job.id,
      String(state.attempt),
      state.category,
      String(remainingRetention(job, now)),
      String(state.nextAt),
    );
    await this.durableWrite();
  }

  async deadLetter(
    job: OutboxJob,
    state: { attempt: number; category: string; now?: number },
  ): Promise<void> {
    const now = state.now ?? Date.now();
    await this.redis.eval(
      DEAD,
      3,
      key("call", job.id),
      key("inflight"),
      key("dead"),
      job.id,
      String(state.attempt),
      state.category,
      String(remainingRetention(job, now)),
      String(now),
    );
    await this.durableWrite();
  }

  async listDeadLetters(): Promise<DeadLetter[]> {
    const ids = await this.redis.zrange(key("dead"), "0", "-1");
    if (ids.length === 0) return [];
    const pipeline = this.redis.pipeline();
    for (const id of ids) pipeline.hgetall(key("call", id));
    const results = await pipeline.exec();
    if (!results) throw new Error("Redis dead-letter inspection failed");
    const deadLetters: DeadLetter[] = [];
    const stale: string[] = [];
    results.forEach(([error, value], index) => {
      if (error) throw error;
      const id = ids[index];
      if (!id) return;
      if (!isStringRecord(value) || Object.keys(value).length === 0) {
        stale.push(id);
        return;
      }
      deadLetters.push({
        attempt: Number(value.attempt),
        category: value.lastError ?? "unknown",
        createdAt: Number(value.createdAt),
        id,
      });
    });
    if (stale.length > 0) await this.redis.zrem(key("dead"), ...stale);
    return deadLetters;
  }

  async retryDeadLetter(id: string, now = Date.now()): Promise<void> {
    assertJobId(id);
    const result = await this.redis.eval(
      ADMIN_RETRY,
      3,
      key("call", id),
      key("dead"),
      key("ready"),
      id,
      String(now - MAX_RETRY_AGE_MS),
      String(now),
    );
    if (result !== "QUEUED") throw new Error(`Dead-letter retry refused: ${String(result)}`);
    await this.durableWrite();
  }

  async discardDeadLetter(id: string): Promise<void> {
    assertJobId(id);
    const result = await this.redis.eval(ADMIN_DISCARD, 2, key("call", id), key("dead"), id);
    if (result !== "DISCARDED") throw new Error(`Dead-letter discard refused: ${String(result)}`);
    await this.durableWrite();
  }
}

function parseJob(value: unknown): OutboxJob {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("Redis returned an invalid outbox job");
  }
  const [id, ...fields] = value;
  if (!id || fields.length % 2 !== 0) throw new Error("Redis returned an invalid outbox job");
  const record: Record<string, string> = {};
  for (let index = 0; index < fields.length; index += 2) {
    const field = fields[index];
    const fieldValue = fields[index + 1];
    if (field && fieldValue !== undefined) record[field] = fieldValue;
  }
  const attempt = record.attempt;
  const createdAt = record.createdAt;
  const payload = record.payload;
  const payloadHash = record.payloadHash;
  const status = record.status;
  if (!attempt || !createdAt || !payload || !payloadHash || !status) {
    throw new Error("Redis outbox job is incomplete");
  }
  return {
    attempt,
    createdAt,
    id,
    payload,
    payloadHash,
    status,
    ...(record.lastError ? { lastError: record.lastError } : {}),
  };
}

function assertJobId(id: string): void {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Job ID must be a SHA-256 hex digest");
}

function remainingRetention(job: OutboxJob, now: number): number {
  return Math.max(
    1,
    Math.floor((Number(job.createdAt) + RETENTION_SECONDS * 1_000 - now) / 1_000),
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string");
}
