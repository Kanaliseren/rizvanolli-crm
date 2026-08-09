const PREFIX = "rizvanolli:email-bridge:v1";
const RETENTION_SECONDS = 7 * 24 * 60 * 60;

const key = (kind, id = "") => `${PREFIX}:${kind}${id ? `:${id}` : ""}`;
const remainingRetention = (job, now) =>
  Math.max(1, Math.floor((Number(job.createdAt) + RETENTION_SECONDS * 1000 - now) / 1000));

const ENQUEUE = `
local existing = redis.call('GET', KEYS[1])
if existing and existing ~= ARGV[2] then return 'CONFLICT' end
if existing then return 'DUPLICATE' end
redis.call('HSET', KEYS[2],
  'payload', ARGV[1], 'envelopeHash', ARGV[2], 'createdAt', ARGV[3],
  'attempt', '0', 'recipients', ARGV[4], 'attachments', ARGV[5], 'status', 'queued')
redis.call('EXPIRE', KEYS[2], ARGV[6])
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[6])
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[7])
return 'QUEUED'
`;

const CLAIM = `
local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
for _, id in ipairs(expired) do
  redis.call('ZREM', KEYS[2], id)
  if redis.call('EXISTS', KEYS[3] .. id) == 1 then redis.call('ZADD', KEYS[1], ARGV[1], id) end
end
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)
if #ids == 0 then return nil end
local id = ids[1]
redis.call('ZREM', KEYS[1], id)
redis.call('ZADD', KEYS[2], ARGV[2], id)
redis.call('HSET', KEYS[3] .. id, 'status', 'sending')
return {id, unpack(redis.call('HGETALL', KEYS[3] .. id))}
`;

const SUCCESS = `
local envelope = redis.call('HGET', KEYS[1], 'envelopeHash')
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('SET', KEYS[3], envelope, 'EX', ARGV[2])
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

const toObject = (values) => {
  const result = {};
  for (let index = 1; index < values.length; index += 2) result[values[index]] = values[index + 1];
  return { id: values[0], ...result };
};

export class Outbox {
  constructor(redis) {
    this.redis = redis;
  }

  async durableWrite() {
    const result = await this.redis.call("WAITAOF", 1, 0, 5000);
    const localFsyncs = Array.isArray(result) ? Number(result[0]) : 0;
    if (localFsyncs < 1) throw new Error("Redis AOF durability confirmation failed");
  }

  async assertReady() {
    if ((await this.redis.ping()) !== "PONG") throw new Error("Redis is unavailable");
    const aofEnabled = await this.redis.config("GET", "appendonly");
    if (aofEnabled.at(-1) !== "yes") throw new Error("Redis appendonly must be enabled");
  }

  async enqueue(message, now = Date.now()) {
    const result = await this.redis.eval(
      ENQUEUE,
      3,
      key("dedupe", message.id),
      key("message", message.id),
      key("ready"),
      message.payloadJson,
      message.envelopeHash,
      String(now),
      String(message.recipientCount),
      String(message.attachmentCount),
      String(RETENTION_SECONDS),
      message.id,
    );
    await this.durableWrite();
    if (result === "CONFLICT") throw new Error("Idempotency envelope conflict");
    return result;
  }

  async claim(now = Date.now()) {
    const values = await this.redis.eval(
      CLAIM,
      3,
      key("ready"),
      key("inflight"),
      `${key("message")}:`,
      String(now),
      String(now + 60_000),
    );
    return values ? toObject(values) : null;
  }

  async complete(job) {
    await this.redis.eval(
      SUCCESS,
      3,
      key("message", job.id),
      key("inflight"),
      key("dedupe", job.id),
      job.id,
      String(RETENTION_SECONDS),
    );
    await this.durableWrite();
  }

  async retry(job, { attempt, category, nextAt, now = Date.now() }) {
    await this.redis.eval(
      RETRY,
      3,
      key("message", job.id),
      key("inflight"),
      key("ready"),
      job.id,
      String(attempt),
      category,
      String(remainingRetention(job, now)),
      String(nextAt),
    );
    await this.durableWrite();
  }

  async deadLetter(job, { attempt, category, now = Date.now() }) {
    await this.redis.eval(
      DEAD,
      3,
      key("message", job.id),
      key("inflight"),
      key("dead"),
      job.id,
      String(attempt),
      category,
      String(remainingRetention(job, now)),
      String(now),
    );
    await this.durableWrite();
  }
}
