import type { FinalizedCallEnvelope } from "./calls.js";
import { logEvent } from "./logger.js";
import type { CallOutbox, OutboxJob } from "./outbox.js";
import { TwentyRequestError, type TwentyClient } from "./twenty.js";

const MAX_ATTEMPTS = 12;
const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1_000;

type WorkerOutbox = Pick<CallOutbox, "claim" | "complete" | "deadLetter" | "retry">;
type CallSynchronizer = Pick<TwentyClient, "synchronize">;

export class CallDeliveryWorker {
  running = false;

  constructor(
    private readonly options: {
      outbox: WorkerOutbox;
      random?: () => number;
      synchronizer: CallSynchronizer;
      writeLog?: (line: string) => void;
    },
  ) {}

  async processOne(now = Date.now()): Promise<boolean> {
    const job = await this.options.outbox.claim(now);
    if (!job) return false;
    const attempt = Number(job.attempt) + 1;
    const age = now - Number(job.createdAt);
    if (age >= MAX_AGE_MS) {
      await this.options.outbox.deadLetter(job, {
        attempt: Number(job.attempt),
        category: "retry_age_expired",
        now,
      });
      this.log({
        attempt: Number(job.attempt),
        category: "retry_age_expired",
        event: "call_delivery_dead",
        jobId: job.id,
        status: "dead",
      });
      return true;
    }

    const startedAt = Date.now();
    let synchronized = false;
    try {
      const envelope = parseEnvelope(job);
      const result = await this.options.synchronizer.synchronize(envelope);
      synchronized = true;
      await this.options.outbox.complete(job);
      this.log({
        attempt,
        durationMs: Date.now() - startedAt,
        event: "call_delivery_succeeded",
        jobId: job.id,
        status: result,
      });
    } catch (error) {
      if (synchronized) {
        this.log({
          attempt,
          category: "completion_unconfirmed",
          event: "call_delivery_completion_unconfirmed",
          jobId: job.id,
          status: "synchronized",
        });
        return true;
      }
      const deliveryError = error instanceof TwentyRequestError
        ? error
        : new TwentyRequestError("internal_error", true);
      if (!deliveryError.retryable || attempt >= MAX_ATTEMPTS || age >= MAX_AGE_MS) {
        await this.options.outbox.deadLetter(job, {
          attempt,
          category: deliveryError.category,
          now,
        });
        this.log({
          attempt,
          category: deliveryError.category,
          event: "call_delivery_dead",
          jobId: job.id,
          status: "dead",
        });
      } else {
        const ceiling = Math.min(3_600_000, 10_000 * 2 ** (attempt - 1));
        const delay = Math.floor((this.options.random ?? Math.random)() * ceiling);
        await this.options.outbox.retry(job, {
          attempt,
          category: deliveryError.category,
          nextAt: now + delay,
          now,
        });
        this.log({
          attempt,
          category: deliveryError.category,
          event: "call_delivery_retry",
          jobId: job.id,
          status: "queued",
        });
      }
    }
    return true;
  }

  async start(): Promise<void> {
    this.running = true;
    while (this.running) {
      try {
        if (!(await this.processOne())) await pause(1_000);
      } catch {
        this.log({ category: "worker_error", event: "call_worker_error", status: "retrying" });
        await pause(1_000);
      }
    }
  }

  stop(): void {
    this.running = false;
  }

  private log(fields: Record<string, unknown>): void {
    logEvent(fields, this.options.writeLog);
  }
}

function parseEnvelope(job: OutboxJob): FinalizedCallEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(job.payload);
  } catch {
    throw new TwentyRequestError("invalid_envelope", false);
  }
  if (!isRecord(parsed) || parsed.providerCallKey !== job.id) {
    throw new TwentyRequestError("invalid_envelope", false);
  }
  const endedAt = parsed.endedAt;
  const internalExtension = parsed.internalExtension;
  const providerCallId = parsed.providerCallId;
  const providerCallKey = parsed.providerCallKey;
  const startedAt = parsed.startedAt;
  const summary = parsed.summary;
  if (
    typeof endedAt !== "string" ||
    typeof internalExtension !== "string" ||
    typeof providerCallId !== "string" ||
    typeof providerCallKey !== "string" ||
    typeof startedAt !== "string" ||
    typeof summary !== "string"
  ) {
    throw new TwentyRequestError("invalid_envelope", false);
  }
  if (
    typeof parsed.durationSeconds !== "number" ||
    (parsed.answeredAt !== null && typeof parsed.answeredAt !== "string") ||
    (parsed.externalPhoneE164 !== null && typeof parsed.externalPhoneE164 !== "string") ||
    (parsed.direction !== "INBOUND" && parsed.direction !== "OUTBOUND") ||
    (parsed.status !== "ANSWERED" && parsed.status !== "UNANSWERED")
  ) {
    throw new TwentyRequestError("invalid_envelope", false);
  }
  return {
    answeredAt: parsed.answeredAt,
    direction: parsed.direction,
    durationSeconds: parsed.durationSeconds,
    endedAt,
    externalPhoneE164: parsed.externalPhoneE164,
    internalExtension,
    providerCallId,
    providerCallKey,
    startedAt,
    status: parsed.status,
    summary,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
