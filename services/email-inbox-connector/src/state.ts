import type { Redis } from "ioredis";
import { EPOCH_TS, type SyncCursor } from "./emails.js";

/**
 * Every key this service owns lives under one dedicated, versioned prefix.
 * Redis holds cursor state, retry counters, quarantine metadata and sweep
 * markers only — never a subject, body, handle, or display name.
 */
const PREFIX = "rizvanolli:email-inbox:v1";
const FAILURE_RETENTION_SECONDS = 7 * 24 * 60 * 60;

const key = (kind: string, id = "") => `${PREFIX}:${kind}${id ? `:${id}` : ""}`;

const RECORD_FAILURE = `
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
redis.call('HSETNX', KEYS[1], 'firstFailedAt', ARGV[1])
redis.call('HSET', KEYS[1], 'category', ARGV[2], 'lastFailedAt', ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return {attempts, redis.call('HGET', KEYS[1], 'firstFailedAt')}
`;

const QUARANTINE = `
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
redis.call('HSET', KEYS[2],
  'attempts', ARGV[3], 'category', ARGV[4],
  'firstFailedAt', ARGV[5], 'quarantinedAt', ARGV[2])
redis.call('DEL', KEYS[3])
return 1
`;

const RELEASE_QUARANTINE = `
if redis.call('ZREM', KEYS[1], ARGV[1]) == 0 then return 'NOT_FOUND' end
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
return 'RELEASED'
`;

const DISCARD_QUARANTINE = `
if redis.call('ZREM', KEYS[1], ARGV[1]) == 0 then return 'NOT_FOUND' end
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
redis.call('SADD', KEYS[4], ARGV[1])
return 'DISCARDED'
`;

const CLAIM_MARKER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1])
return 1
`;

type RedisClient = Pick<
  Redis,
  | "call"
  | "config"
  | "del"
  | "eval"
  | "get"
  | "hgetall"
  | "hset"
  | "ping"
  | "pipeline"
  | "set"
  | "smembers"
  | "zcard"
  | "zrange"
>;

export interface FailureState {
  attempts: number;
  category: string;
  firstFailedAt: number;
  lastFailedAt: number;
}

export interface QuarantineEntry {
  attempts: number;
  category: string;
  firstFailedAt: number;
  messageId: string;
  quarantinedAt: number;
}

export class InboxState {
  constructor(private readonly redis: RedisClient) {}

  /**
   * The cursor is not canonical — losing it costs a rescan, never data — but
   * quarantine and nonce state are, so every state transition is acknowledged
   * by the AOF before it is treated as applied.
   */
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

  /** An absent cursor means "start from epoch"; a full rescan is idempotent. */
  async getCursor(): Promise<SyncCursor> {
    const stored = await this.redis.hgetall(key("cursor"));
    const ts = stored?.ts;
    if (!ts) return { doneIdsAtTs: [], ts: EPOCH_TS };
    let doneIdsAtTs: string[] = [];
    if (stored.doneIdsAtTs) {
      try {
        const parsed: unknown = JSON.parse(stored.doneIdsAtTs);
        if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) {
          doneIdsAtTs = parsed;
        }
      } catch {
        doneIdsAtTs = [];
      }
    }
    return { doneIdsAtTs, ts };
  }

  async setCursor(cursor: SyncCursor): Promise<void> {
    await this.redis.hset(key("cursor"), {
      doneIdsAtTs: JSON.stringify(cursor.doneIdsAtTs),
      ts: cursor.ts,
    });
    await this.durableWrite();
  }

  async resetCursor(): Promise<void> {
    await this.redis.del(key("cursor"));
    await this.durableWrite();
  }

  async getFailure(messageId: string): Promise<FailureState | null> {
    const stored = await this.redis.hgetall(key("failure", messageId));
    if (!stored?.attempts) return null;
    return {
      attempts: Number(stored.attempts),
      category: stored.category ?? "unknown",
      firstFailedAt: Number(stored.firstFailedAt ?? 0),
      lastFailedAt: Number(stored.lastFailedAt ?? stored.firstFailedAt ?? 0),
    };
  }

  async recordFailure(messageId: string, category: string, now: number): Promise<FailureState> {
    const result = await this.redis.eval(
      RECORD_FAILURE,
      1,
      key("failure", messageId),
      String(now),
      category,
      String(FAILURE_RETENTION_SECONDS),
    );
    if (!Array.isArray(result)) throw new Error("Redis returned an invalid failure state");
    return {
      attempts: Number(result[0]),
      category,
      firstFailedAt: Number(result[1] ?? now),
      lastFailedAt: now,
    };
  }

  async clearFailure(messageId: string): Promise<void> {
    await this.redis.del(key("failure", messageId));
  }

  /** Quarantine holds an ID, a category and timestamps. Never any content. */
  async quarantine(messageId: string, failure: FailureState, now: number): Promise<void> {
    await this.redis.eval(
      QUARANTINE,
      3,
      key("quarantine"),
      key("quarantine", messageId),
      key("failure", messageId),
      messageId,
      String(now),
      String(failure.attempts),
      failure.category,
      String(failure.firstFailedAt),
    );
    await this.durableWrite();
  }

  async listQuarantine(): Promise<QuarantineEntry[]> {
    const ids = await this.redis.zrange(key("quarantine"), "0", "-1");
    if (ids.length === 0) return [];
    const pipeline = this.redis.pipeline();
    for (const id of ids) pipeline.hgetall(key("quarantine", id));
    const results = await pipeline.exec();
    if (!results) throw new Error("Redis quarantine inspection failed");
    const entries: QuarantineEntry[] = [];
    results.forEach(([error, value], index) => {
      if (error) throw error;
      const messageId = ids[index];
      if (!messageId || !isStringRecord(value)) return;
      entries.push({
        attempts: Number(value.attempts ?? 0),
        category: value.category ?? "unknown",
        firstFailedAt: Number(value.firstFailedAt ?? 0),
        messageId,
        quarantinedAt: Number(value.quarantinedAt ?? 0),
      });
    });
    return entries;
  }

  async quarantineCount(): Promise<number> {
    return this.redis.zcard(key("quarantine"));
  }

  /**
   * IDs the ingest loop must skip and the completeness check must treat as
   * explained: quarantined messages plus operator-discarded ones.
   */
  async excludedMessageIds(): Promise<Set<string>> {
    const quarantined = await this.redis.zrange(key("quarantine"), "0", "-1");
    const discarded = await this.redis.smembers(key("discarded"));
    return new Set([...quarantined, ...discarded]);
  }

  /** Admin `retry`: clear quarantine and attempts so the message is retried. */
  async releaseQuarantined(messageId: string): Promise<void> {
    const result = await this.redis.eval(
      RELEASE_QUARANTINE,
      3,
      key("quarantine"),
      key("quarantine", messageId),
      key("failure", messageId),
      messageId,
    );
    if (result !== "RELEASED") throw new Error(`Quarantine retry refused: ${String(result)}`);
    await this.durableWrite();
  }

  /** Admin `discard`: stop retrying permanently and stop degrading /readyz. */
  async discardQuarantined(messageId: string): Promise<void> {
    const result = await this.redis.eval(
      DISCARD_QUARANTINE,
      4,
      key("quarantine"),
      key("quarantine", messageId),
      key("failure", messageId),
      key("discarded"),
      messageId,
    );
    if (result !== "DISCARDED") throw new Error(`Quarantine discard refused: ${String(result)}`);
    await this.durableWrite();
  }

  /**
   * FORCE_RECONCILE authorizes exactly one override sweep. The used nonce is
   * recorded durably so a restart, a redeploy, or a second daily sweep cannot
   * reuse it.
   */
  async isNonceSpent(nonce: string): Promise<boolean> {
    return (await this.redis.get(key("force-nonce", nonce))) !== null;
  }

  async spendNonce(nonce: string, now: number): Promise<void> {
    await this.redis.set(key("force-nonce", nonce), String(now));
    await this.durableWrite();
  }

  /** True when this process is the first to claim `name` for the given day. */
  async claimDailyMarker(name: string, day: string): Promise<boolean> {
    const result = await this.redis.eval(CLAIM_MARKER, 1, key("marker", name), day);
    return Number(result) === 1;
  }

  async lastRescanAt(): Promise<number> {
    const value = await this.redis.get(key("rescan-at"));
    return value ? Number(value) : 0;
  }

  /** Rescheduling a rescan is exactly "forget the cursor, start from epoch". */
  async recordRescan(now: number): Promise<void> {
    await this.redis.set(key("rescan-at"), String(now));
    await this.redis.del(key("cursor"));
    await this.durableWrite();
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string");
}
